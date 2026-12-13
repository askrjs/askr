import { createIsland } from "@askrjs/askr/boot";
import { Link } from "@askrjs/askr/router";
import {
  Input,
  InputGroup,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarRail,
  SidebarTrigger,
} from "../../../src/components";
import "../../../src/themes/default/index.css";

export function stackedInputs(root: HTMLElement) {
  createIsland({
    root,
    component: () => (
      <>
        <Input aria-label="Regular" />
        <InputGroup orientation="vertical">
          <Input aria-label="First" />
          <Input aria-label="Last" />
        </InputGroup>
      </>
    ),
  });
}

export function disabledLinks(root: HTMLElement) {
  const calls: string[] = [];
  const parts = [SidebarTrigger, SidebarMenuButton, SidebarMenuAction, SidebarRail];
  createIsland({
    root,
    component: () => (
      <div>
        {parts.map((Part, index) => (
          <Part asChild disabled key={index}>
            <a
              href="#disabled"
              onClick={() => calls.push("click")}
              onKeyDown={() => calls.push("key")}
            >
              Disabled {index}
            </a>
          </Part>
        ))}
        <SidebarMenuButton asChild disabled>
          <Link href="#disabled" onPress={() => calls.push("press")}>
            Disabled route
          </Link>
        </SidebarMenuButton>
        <SidebarMenuButton asChild>
          <a href="#enabled" onClick={() => calls.push("enabled")}>
            Enabled
          </a>
        </SidebarMenuButton>
      </div>
    ),
  });
  return { calls: () => calls };
}
