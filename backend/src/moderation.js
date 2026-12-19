function uppercaseRatio(value) {
  const letters = value.replace(/[^\p{L}]/gu, '');
  if (letters.length < 20) return 0;
  const uppercase = letters.replace(/[^\p{Lu}]/gu, '');
  return uppercase.length / letters.length;
}

function matchesRule(rule, { text, categoryCode }) {
  if (!rule.enabled) return false;
  if (rule.kind === 'category') return categoryCode === rule.value;
  if (rule.kind === 'term') {
    const term = String(rule.value || '').trim().toLocaleLowerCase('ru');
    return term.length > 0 && text.includes(term);
  }
  if (rule.kind === 'regex') {
    try {
      return new RegExp(rule.value, 'iu').test(text);
    } catch {
      return false;
    }
  }
  return false;
}

export function evaluateModeration({ title, description, categoryCode, rules = [], duplicatePhone = false }) {
  const text = `${title}\n${description}`.toLocaleLowerCase('ru');
  let reviewReason = null;

  for (const rule of rules) {
    if (!matchesRule(rule, { text, categoryCode })) continue;
    if (rule.action === 'reject') {
      return { decision: 'reject', reason: rule.code };
    }
    if (!reviewReason) reviewReason = rule.code;
  }

  if (reviewReason) return { decision: 'review', reason: reviewReason };

  if (/https?:\/\/|www\.|t\.me\//iu.test(text)) {
    return { decision: 'review', reason: 'heuristic.links' };
  }
  if (uppercaseRatio(String(title || '')) > 0.7) {
    return { decision: 'review', reason: 'heuristic.caps' };
  }
  if (duplicatePhone) {
    return { decision: 'review', reason: 'heuristic.duplicate_phone' };
  }
  return { decision: 'approve', reason: null };
}

export async function loadModerationRules(db) {
  const result = await db.query(
    'SELECT code, kind, value, action, enabled FROM moderation_rules ORDER BY id'
  );
  return result.rows;
}

export async function hasRecentDuplicatePhone(db, phoneNormalized) {
  if (!phoneNormalized) return false;
  const result = await db.query(
    `SELECT 1 FROM listings
     WHERE phone_normalized = $1
       AND created_at > NOW() - INTERVAL '24 hours'
       AND status <> 'blocked'
     LIMIT 1`,
    [phoneNormalized]
  );
  return result.rows.length > 0;
}

export async function evaluateListingModeration(db, listing) {
  const rules = await loadModerationRules(db);
  const duplicatePhone = await hasRecentDuplicatePhone(db, listing.phone_normalized);
  return evaluateModeration({
    title: listing.title,
    description: listing.description,
    categoryCode: listing.category_code,
    rules,
    duplicatePhone,
  });
}