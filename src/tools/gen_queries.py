# spec_data.py의 SQL을 lib/queries.ts로 생성 (명세서와 코드의 SQL을 항상 동일하게 유지)
import sys; sys.path.insert(0, '.')
from spec_data import QUERIES
out = ["// 자동 생성 파일: gen_queries.py (spec_data.py → 명세서 Query 시트와 동일한 SQL)", "export const Q = {"]
for q in QUERIES:
    key = q[0].replace('-', '_')
    sql = q[3].replace('\\', '\\\\').replace('`', '\\`').replace('${', '\\${')
    out.append(f"  // {q[0]} {q[1]}\n  {key}: `{sql}`,")
out.append("} as const;\n")
open('lib/queries.ts', 'w').write("\n".join(out))
print('ok', len(QUERIES))
