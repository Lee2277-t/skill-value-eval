import { readFileSync } from 'node:fs';

const [mode, argument, message] = process.argv.slice(2);
let prompt;
try {
  // 夹具同时接受文件参数和参数中的 prompt，验证两条调用路径都收到相同内容。
  prompt = JSON.parse(argument.startsWith('{') ? argument : readFileSync(argument, 'utf8'));
} catch (error) {
  console.error('夹具无法读取试验提示词：' + error.message);
  process.exit(6);
}

if (mode === 'message' && !message?.trim()) process.exit(7);
if (mode === 'hang') {
  setTimeout(() => process.exit(0), 2500);
} else if (prompt.phase === 'paraphrase') {
  if (mode === 'errors' && prompt.skill.name === 'broken') {
    console.error('夹具刻意模拟 agent 崩溃');
    process.exit(8);
  }
  if (mode === 'catalog' && !prompt.skill.whenNotToUse) process.exit(9);
  const task = '[' + prompt.skill.name + '] 请帮我检查刚收到的发货记录，看看哪些地方应该先找仓库同事确认。';
  console.log(JSON.stringify({ task }));
} else if (prompt.phase === 'recall' && mode === 'hard') {
  // 确认候选集没有携带目标标记或相似度，避免夹具在比真实模型更多的输入上通过。
  if ('catalog' in prompt || !Array.isArray(prompt.candidates) ||
      prompt.candidates.some(candidate => Object.keys(candidate).sort().join() !== 'description,name' ||
        typeof candidate.name !== 'string' || typeof candidate.description !== 'string')) process.exit(13);
  const names = prompt.candidates.map(candidate => candidate.name);
  const name = prompt.task.match(/^\[(.*?)\]/)?.[1];
  if (!names.includes(name) || names.length !== new Set(names).size) process.exit(14);
  const pick = name === 'third' ? 'outside-candidates' : name === 'second' ? names.find(item => item !== name) : name;
  console.log(JSON.stringify({ pick }));
} else if (prompt.phase === 'recall') {
  const catalog = prompt.catalog.map(row => row.split(' — ')[0]);
  const name = prompt.task.match(/^\[(.*?)\]/)?.[1];
  if (!catalog.includes(name)) process.exit(10);
  if (mode === 'catalog' && (catalog.length !== 6 || !catalog.includes('warehouse-six'))) process.exit(11);
  if (mode === 'errors' && name === 'malformed') {
    console.log('夹具刻意模拟无效 JSON');
  } else if (name === 'second') {
    // 模拟 opencode 把同一段 Markdown JSON 拆成多个事件。
    for (const fragment of ['```json\n', '{"picks":["first","second","third"]}', '\n```']) {
      console.log(JSON.stringify({ type: 'text', part: { text: fragment } }));
    }
  } else if (name === 'third') {
    console.log(JSON.stringify({ picks: ['THIRD', 'first', 'second'] }));
  } else {
    console.log(JSON.stringify({ picks: [name, ...catalog.filter(item => item !== name)].slice(0, 3) }));
  }
} else {
  process.exit(12);
}
