import { describe, it } from "vite-plus/test";
import { RuleTester } from "vite-plus/lint/plugins-dev";
import plugin from "../src/index";

RuleTester.describe = describe;
RuleTester.it = it;

const tester = new RuleTester({ languageOptions: { parserOptions: { lang: "tsx" } } });

tester.run("stable-key", plugin.rules["stable-key"], {
  valid: [
    {
      code: 'import { For } from "@askrjs/askr/control"; <For each={[1]} byIndex>{item => item}</For>;',
      filename: "valid.tsx",
    },
    {
      code: 'import { For } from "some-other-library"; <For each={[1]} by={(_, index) => index}>{item => item}</For>;',
      filename: "unrelated.tsx",
    },
  ],
  invalid: [
    {
      code: 'import { For as Rows } from "@askrjs/askr/control"; <Rows each={[1]} by={(_, index) => index}>{item => item}</Rows>;',
      filename: "invalid.tsx",
      errors: [{ message: /uses its item index as a key/ }],
    },
  ],
});

tester.run("import-subpath", plugin.rules["import-subpath"], {
  valid: [{ code: 'import { For } from "@askrjs/askr/control";', filename: "valid.tsx" }],
  invalid: [
    {
      code: 'import Askr, { For as Rows } from "@askrjs/askr";',
      errors: [{ message: /specifiers? owned by public subpaths/ }],
      filename: "imports.tsx",
      output:
        'import Askr from "@askrjs/askr";\nimport { For as Rows } from "@askrjs/askr/control";',
    },
  ],
});
