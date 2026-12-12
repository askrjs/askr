import { describe, expect, it } from "vite-plus/test";
import { CardTitle } from "../../src/components/card/card";
import {
  serializeCssDeclarations,
  styleDeclarationsToClass,
} from "../../src/components/_internal/style";

describe("catalog and composition contracts", () => {
  it("should render correct heading levels given card title options when semantic levels vary", () => {
    expect(CardTitle({ titleAs: "h2", children: "Section" }).type).toBe("h2");
    expect(CardTitle({ titleAs: "h4", children: "Detail" }).type).toBe("h4");
  });

  it("should preserve slot names and generated classes given nested catalog composition when children change", () => {
    const title = CardTitle({ children: "Stable", class: "consumer-title" });
    expect(title.props["data-slot"]).toBe("card-title");
    expect(title.props.class).toContain("card-title");
    expect(title.props.class).toContain("consumer-title");
  });

  it("should render deterministic catalog markup given identical props when components remount", () => {
    expect(CardTitle({ titleAs: "h3", children: "Same" })).toEqual(
      CardTitle({ titleAs: "h3", children: "Same" }),
    );
  });
});

describe("style serialization", () => {
  it("should reject unsafe or unscoped custom-property injection given consumer style overrides when generated theme rules are serialized", () => {
    expect(styleDeclarationsToClass("--safe-token:var(--ak-color-text)")).toMatch(/^ak-style-/);
    expect(
      serializeCssDeclarations({
        "--safe-token": "var(--ak-color-text)",
        "--unsafe}body": "red",
        "--unsafe-value": "red; } .pwned { color: red",
        background: 'url("javascript:alert(1)")',
      }),
    ).toBe("--safe-token:var(--ak-color-text)");
  });
});
