# OJ parser fixtures

- `luogu-P12345.html`: actual public page from https://www.luogu.com.cn/problem/P12345 retrieved on 2026-12-02. A fill-in task with empty input, hint and samples, explicitly requiring an executable program to print an integer. This is a valid no-input problem, not missing statement data.

- `atcoder-abc100-a.html`: actual public HTML retrieved on 2026-12-02 from https://atcoder.jp/contests/abc100/tasks/abc100_a?lang=en . Used for parser regression only; the problem and page belong to their respective authors and AtCoder.
- `atcoder-abc001-1.html`: actual historical Japanese task page from https://atcoder.jp/contests/abc001/tasks/abc001_1?lang=en . Exercises headings outside section elements and constraints embedded in the input specification.
- `codeforces-structure.html`: synthetic structural fixture authored for this project. It is not a downloaded official problem. Live requests to Codeforces returned HTTP 403 in this development environment, including outside the execution sandbox. It tests the parser, not connectivity or universal page compatibility.
- `luogu-P1001.html`, `luogu-P1048.html`: actual public problem pages retrieved on 2026-12-02 from https://www.luogu.com.cn/problem/P1001 and https://www.luogu.com.cn/problem/P1048 . The public `lentille-context` JSON is parsed without running page scripts. These fixtures contain the page's public metadata and belong to their respective authors / Luogu.

`node scripts/fetch-oj-fixtures.mjs` explicitly refreshes the AtCoder fixture; normal tests read these files offline.
