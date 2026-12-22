/** Classify display text without treating an arbitrary port or URL path as an HTTP status. */
export function connectionIssue(raw = '') {
  const status = raw.match(/(?:\bHTTP(?:\/\d(?:\.\d)?)?\s*[: ]\s*|\bstatus(?: code)?\s*[:= ]\s*|^\s*)(401|403)\b/i)?.[1]
    ?? raw.match(/\b(401)\s+Unauthorized\b|\b(403)\s+Forbidden\b/i)?.slice(1).find(Boolean);
  if (status === '401') return { reason: '认证失败', advice: '检查此服务器的凭据是否有效，再重试连接。' };
  if (status === '403') return { reason: '无访问权限', advice: '请向服务管理员确认当前账号是否有访问权限。' };
  if (/超时|timed?[ -]?out/i.test(raw)) return { reason: '连接超时', advice: '确认服务正在运行且网络可达，然后重试。' };
  if (/protocol|handshake|协议|握手/i.test(raw)) return { reason: '协议握手失败', advice: '确认地址指向 Streamable HTTP 端点，并检查服务支持的 MCP 版本。' };
  if (/network|cors|fetch|unreachable|refused|网络|不可达/i.test(raw)) return { reason: '服务器不可达', advice: '检查地址和网络；在浏览器中连接时也请检查服务的跨域设置。' };
  return { reason: '连接失败', advice: '确认服务器地址和运行状态，或查看错误详情后重试。' };
}
