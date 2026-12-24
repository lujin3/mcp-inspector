// @vitest-environment jsdom
import {beforeEach,expect,it} from 'vitest';
import {newThread,readHistory,writeHistory} from '../agentHistory';
beforeEach(()=>localStorage.clear());
it('本机保存工具参数和结果，恢复中断而不恢复运行态',()=>{
  const thread=newThread(); thread.running=true;
  thread.turns=[{prompt:'查工单',text:'部分回答',calls:[{callId:'c',binding:'internal-map',tool:'lookup',serverConfigId:'s',sessionGeneration:2,arguments:{token:'private-argument'},result:'private-result',status:'dispatched'}]}];
  writeHistory([thread]);
  expect(localStorage.getItem(localStorage.key(0)!)).not.toMatch(/internal-map|sessionGeneration/);
  const [saved]=readHistory();
  expect(saved.turns[0].calls[0]).toMatchObject({arguments:{token:"private-argument"},result:"private-result"});
  expect(saved.running).toBe(false);expect(saved.turns[0].error).toContain('中断');expect(saved.turns[0].calls[0].status).toBe('outcome_unknown');
});
it.each(['{','{"version":2,"threads":[]}','{"version":1,"threads":[{}]}'])('拒绝无效记录 %s',s=>{
  writeHistory([]);localStorage.setItem(localStorage.key(0)!,s);expect(readHistory).toThrow();
});
