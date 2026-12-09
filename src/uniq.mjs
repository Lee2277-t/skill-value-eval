export function trigrams(description) {
  const text = description.toLowerCase().replace(/\p{P}+/gu, '').replace(/\s+/gu, ' ').trim();
  const characters = [...text];
  const grams = new Set();
  for (let i = 2; i < characters.length; i += 1) grams.add(characters.slice(i - 2, i + 1).join(''));
  return grams;
}

export function jaccard(left, right) {
  if (left.size > right.size) return jaccard(right, left);
  if (!left.size) return 0;
  let common = 0;
  for (const gram of left) if (right.has(gram)) common += 1;
  return common / (left.size + right.size - common);
}

export function uniqueness(skills) {
  const grams = skills.map(skill => trigrams(skill.description));
  const result = skills.map(() => ({ max: 0, nearest: null, names: [], pairs: [] }));
  // 每对只比较一次，再把可解释的证据分发给两端技能。
  for (let i = 0; i < skills.length; i += 1) {
    for (let j = i + 1; j < skills.length; j += 1) {
      const similarity = jaccard(grams[i], grams[j]);
      for (const [left, right] of [[i, j], [j, i]]) {
        const row = result[left];
        if (similarity > row.max) {
          row.max = similarity;
          row.nearest = skills[right].dir;
        }
        if (similarity >= 0.8) row.pairs.push(`疑似重复对 ${skills[right].dir}（Jaccard ${similarity.toFixed(3)}）`);
        if (skills[left].name === skills[right].name) row.names.push(`名称重复 ${skills[right].dir}`);
      }
    }
  }
  return new Map(skills.map((skill, i) => {
    const { max, nearest, names, pairs } = result[i];
    return [skill.dir, {
      score: names.length ? 0 : Math.max(0, 100 - 120 * max),
      evidence: [`描述最大相似度 ${max.toFixed(3)}${nearest ? `，对应 ${nearest}` : ''}`, ...names, ...pairs],
      issues: [...(max > 0 ? ['描述相似度扣分'] : []), ...(pairs.length ? ['疑似重复描述'] : []), ...(names.length ? ['名称重复'] : [])],
    }];
  }));
}
