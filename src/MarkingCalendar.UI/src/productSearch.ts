import type { ProductListGroup, ProductListRow } from "./contracts";
import { normalize } from "./feed";

// A direct exclusion in a row takes precedence over a broader position in that same row.
const matchKinds = ["exact", "prefix", "mention", "broader"] as const;
type MatchKind = typeof matchKinds[number];
export interface CodeMatch {
  kind: MatchKind;
  field: string;
  before: string;
  code: string;
  after: string;
}

interface ProductResult {
  group: ProductListGroup;
  kind: MatchKind | "name";
  rows: { row: ProductListRow; match?: CodeMatch }[];
  groupMatch?: CodeMatch;
}

export function codeDigits(query: string): string {
  return /^\d[\d\s.]*$/.test(query.trim()) ? query.replace(/\D/g, "") : "";
}

export function searchProducts(groups: readonly ProductListGroup[], query: string): ProductResult[] {
  const digits = codeDigits(query);
  if (!digits) {
    const term = normalize(query);
    return groups.filter(group => !term || [group.name, ...(group.scope?.names ?? []), ...group.examples]
      .some(value => normalize(value).includes(term)))
      .map(group => ({ group, kind: "name", rows: group.rows.map(row => ({ row })) }));
  }

  const results: Record<MatchKind, ProductResult[]> = { exact: [], prefix: [], mention: [], broader: [] };
  for (const group of groups) {
    const matches = group.rows.flatMap(row => {
      const match = matchCode(digits, [["ТН ВЭД", row.tnvedText], ["ОКПД 2", row.okpd2Text], ["Условия", row.conditions]]);
      return match ? [{ row, match }] : [];
    });
    const general = matchCode(digits, [["Условия", group.conditions]]);
    for (const kind of matchKinds) {
      const rows = matches.filter(entry => entry.match.kind === kind);
      const groupMatch = kind === "mention" ? general : undefined;
      if (rows.length || groupMatch) results[kind].push({ kind, group, rows, groupMatch });
    }
  }
  return matchKinds.flatMap(kind => results[kind]);
}

// Separators between codes (including a newline) must never be stripped together with spaces inside one code.
function matchCode(digits: string, fields: [string, string][]): CodeMatch | undefined {
  let best: CodeMatch | undefined;
  for (const [field, text] of fields) {
    const tokens = field === "ОКПД 2" ? /\d+(?:\.\d+)*/g
      : /\d+(?:(?:[ \t\u00a0\u202f]+(?!\d{4}(?!\d))|\.)\d+)*/g;
    for (const token of text.matchAll(tokens)) {
      const code = token[0];
      const number = code.replace(/\D/g, "");
      const broader = field === "ТН ВЭД" && digits.length === 10 && number.length >= 4
        && number.length < digits.length && digits.startsWith(number);
      if (!broader && !number.includes(digits)) continue;
      const start = token.index;
      const prefix = text.slice(0, start);
      const open = prefix.lastIndexOf("(");
      const clause = prefix.slice(open > prefix.lastIndexOf(")") ? open : Math.max(prefix.lastIndexOf(")"), prefix.lastIndexOf("\n")) + 1);
      const excluded = /кроме|исключени/iu.test(clause);
      const kind = field === "Условия" || excluded ? "mention"
        : broader ? "broader" : number === digits ? "exact" : number.startsWith(digits) ? "prefix" : "mention";
      if (best && matchKinds.indexOf(kind) >= matchKinds.indexOf(best.kind)) continue;
      const end = start + code.length;
      best = {
        kind, field: excluded ? field + " · исключение" : field,
        before: (start > 64 ? "…" : "") + prefix.slice(-64),
        code,
        after: text.slice(end, end + 52) + (text.length > end + 52 ? "…" : ""),
      };
      if (kind === "exact") return best;
    }
  }
  return best;
}
