//! Read only canonical daily application logs; cursors are dates and byte offsets, never paths.
use super::{log_filename, parse_log_day, today_epoch_day};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{self, BufRead, BufReader, Read, Seek, SeekFrom},
    path::Path,
};

const MAX_LINE: usize = 32 * 1024;
const ROWS: usize = 1000;
#[derive(Clone, Copy, Deserialize, Serialize)]
pub struct Cursor {
    day: u64,
    offset: u64,
}
#[derive(Serialize)]
pub struct Row {
    offset: u64,
    time: String,
    level: String,
    message: String,
}
#[derive(Serialize)]
pub struct Page {
    path: String,
    day: u64,
    rows: Vec<Row>,
    older: Option<Cursor>,
    newer: Cursor,
    reset: bool,
    missing: bool,
}

fn dates(dir: &Path) -> io::Result<Vec<u64>> {
    let mut days = vec![];
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        if !entry.file_type()?.is_file() {
            continue;
        }
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        // Reject invalid date components before calling the retention date parser.
        if !name.is_ascii()
            || name.len() != 24
            || !name.starts_with("inspector-")
            || !name.ends_with(".log")
        {
            continue;
        }
        if !matches!(name[15..17].parse::<u32>(), Ok(1..=12))
            || !matches!(name[18..20].parse::<u32>(), Ok(1..=31))
            || !matches!(name[10..14].parse::<u32>(), Ok(1970..=9999))
        {
            continue;
        }
        if let Some(day) = parse_log_day(name) {
            if log_filename(day) == name {
                days.push(day)
            }
        }
    }
    days.sort_unstable();
    Ok(days)
}
pub fn selected_file(dir: &Path, requested: Option<u64>) -> io::Result<Option<std::path::PathBuf>> {
    let days = dates(dir)?;
    // Never construct a path from an unverified client value.
    let day = match requested {
        Some(day) => days.into_iter().find(|&known| known == day),
        None => days.last().copied(),
    };
    Ok(day.map(|day| dir.join(log_filename(day))))
}
fn row(offset: u64, bytes: &[u8]) -> Row {
    let line = String::from_utf8_lossy(bytes);
    let mut parts = line.trim_end().splitn(2, char::is_whitespace);
    let stamp = parts.next().unwrap_or("");
    let mut rest = parts
        .next()
        .unwrap_or("")
        .trim_start()
        .splitn(2, char::is_whitespace);
    let level = rest.next().unwrap_or("");
    let stamp_ok = stamp.len() >= 20
        && stamp.len() <= 36
        && stamp.contains('T')
        && stamp
            .bytes()
            .all(|b| b.is_ascii_digit() || b"-:.TZ+".contains(&b));
    let valid = stamp_ok && matches!(level, "TRACE" | "DEBUG" | "INFO" | "WARN" | "ERROR");
    let msg = rest.next().unwrap_or("").trim();
    let lower = msg.to_ascii_lowercase();
    // Hide whole sensitive records rather than trying to find where a quoted value ends.
    // Continuations, including PEM bodies, must never be displayed independently.
    let hidden = !valid
        || [
            "authorization",
            "bearer",
            "cookie",
            "token",
            "secret",
            "password",
            "passwd",
            "api-key",
            "api_key",
            "apikey",
            "credential",
            "private key",
            "密钥",
            "授权码",
            "code",
            "eyj",
            "signature",
            "session_id",
        ]
        .iter()
        .any(|k| lower.contains(k));
    Row {
        offset,
        time: if valid { stamp.into() } else { String::new() },
        level: if valid { level.into() } else { "INFO".into() },
        message: if hidden {
            "[敏感或未识别的日志内容已隐藏]".into()
        } else {
            msg.into()
        },
    }
}
pub fn read(dir: &Path, before: Option<Cursor>, after: Option<Cursor>) -> io::Result<Page> {
    let days = match dates(dir) {
        Ok(d) => d,
        Err(e) if e.kind() == io::ErrorKind::NotFound => vec![],
        Err(e) => return Err(e),
    };
    let latest = days.last().copied().unwrap_or_else(today_epoch_day);
    let mut day = latest;
    let mut end_hint = None;
    let mut exhausted = false;
    if let Some(c) = before {
        if days.contains(&c.day) && c.offset > 0 {
            day = c.day;
            end_hint = Some(c.offset)
        } else if let Some(d) = days.iter().copied().filter(|d| *d < c.day).last() {
            day = d
        } else {
            exhausted = true;
        }
    }
    let path = dir.join(log_filename(day));
    let mut page = Page {
        path: path.to_string_lossy().into_owned(),
        day,
        rows: vec![],
        older: None,
        newer: Cursor { day, offset: 0 },
        reset: false,
        missing: days.is_empty(),
    };
    if page.missing || exhausted {
        return Ok(page);
    }
    let mut file = fs::File::open(path)?;
    let len = file.metadata()?.len();
    let live = after.filter(|c| c.day == day && c.offset <= len);
    page.reset = after.is_some() && live.is_none();
    let end = end_hint.unwrap_or(len).min(len);
    // Find the last ROWS records by scanning backwards in small blocks.
    let start = if let Some(c) = live {
        c.offset
    } else {
        let mut remaining = end;
        let mut block = [0u8; 8192];
        let mut count = 0;
        let mut boundary = 0;
        'scan: while remaining > 0 {
            let size = remaining.min(block.len() as u64) as usize;
            remaining -= size as u64;
            file.seek(SeekFrom::Start(remaining))?;
            file.read_exact(&mut block[..size])?;
            for i in (0..size).rev() {
                let next = remaining + i as u64 + 1;
                if block[i] == b'\n' && next < end {
                    count += 1;
                    if count == ROWS {
                        boundary = next;
                        break 'scan;
                    }
                }
            }
        }
        boundary
    };
    file.seek(SeekFrom::Start(start))?;
    let mut reader = BufReader::new(file.take(end - start));
    let mut at = start;
    while at < end && page.rows.len() < ROWS {
        let mut bytes = Vec::new();
        let mut size = 0;
        let mut complete = false;
        while !complete {
            let slice = reader.fill_buf()?;
            if slice.is_empty() {
                break;
            }
            let n = slice
                .iter()
                .position(|&b| b == b'\n')
                .map_or(slice.len(), |i| i + 1);
            complete = slice[n - 1] == b'\n';
            bytes.extend_from_slice(&slice[..n.min(MAX_LINE - bytes.len())]);
            size += n;
            reader.consume(n);
        }
        if size == 0 {
            break;
        }
        if !complete && live.is_some() {
            break;
        }
        // A truncated record cannot be checked in full for sensitive data.
        page.rows.push(if size > MAX_LINE {
            Row {
                offset: at,
                time: String::new(),
                level: "INFO".into(),
                message: "[超长日志已隐藏]".into(),
            }
        } else {
            row(at, &bytes)
        });
        at += size as u64;
    }
    page.newer.offset = at;
    let first = start;
    if first > 0 || days.first().is_some_and(|d| *d < day) {
        page.older = Some(Cursor { day, offset: first });
    }
    Ok(page)
}

#[tauri::command]
pub async fn read_application_logs(
    app: tauri::AppHandle,
    server_id: String,
    before: Option<Cursor>,
    after: Option<Cursor>,
) -> Result<Page, String> {
    use tauri::Manager;
    if server_id.is_empty() || (before.is_some() && after.is_some()) {
        return Err("invalid".into());
    }
    let dir = app.path().app_log_dir().map_err(|_| "unavailable")?;
    tauri::async_runtime::spawn_blocking(move || read(&dir, before, after))
        .await
        .map_err(|_| "unavailable")?
        .map_err(|e| {
            match e.kind() {
                io::ErrorKind::PermissionDenied => "denied",
                io::ErrorKind::NotFound => "missing",
                _ => "unavailable",
            }
            .into()
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pages_follows_rotates_and_hides_sensitive_records() {
        let tmp = tempfile::tempdir().unwrap();
        assert!(read(tmp.path(), None, None).unwrap().missing);
        let day = today_epoch_day();
        let path = tmp.path().join(log_filename(day));
        let prefix = "2026-12-22T12:00:00Z WARN app: ";
        fs::write(
            &path,
            (0..1200)
                .map(|n| format!("{prefix}{n}\n"))
                .collect::<String>(),
        )
        .unwrap();
        let tail = read(tmp.path(), None, None).unwrap();
        assert_eq!(tail.rows.len(), 1000);
        assert!(tail.rows[0].message.ends_with("200"));
        assert_eq!(read(tmp.path(), tail.older, None).unwrap().rows.len(), 200);
        use std::io::Write;
        writeln!(
            fs::OpenOptions::new().append(true).open(path).unwrap(),
            "{prefix}Cookie: sensitive"
        )
        .unwrap();
        let update = read(tmp.path(), None, Some(tail.newer)).unwrap();
        assert_eq!(update.rows.len(), 1);
        assert!(!update.rows[0].message.contains("sensitive"));
        fs::write(
            tmp.path().join(log_filename(day + 1)),
            format!("{prefix}rotated\n"),
        )
        .unwrap();
        let next = read(tmp.path(), None, Some(update.newer)).unwrap();
        assert!(next.reset);
        assert_eq!(next.rows.len(), 1);
        assert_eq!(read(tmp.path(), next.older, None).unwrap().day, day);
    }
}
