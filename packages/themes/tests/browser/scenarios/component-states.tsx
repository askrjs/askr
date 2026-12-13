import { state } from "@askrjs/askr";
import {
  Block,
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogOverlay,
  DialogPortal,
  DialogTrigger,
  Grid,
  Popover,
  PopoverContent,
  PopoverTrigger,
  RadioGroup,
  RadioGroupItem,
  Skeleton,
  Slider,
  SliderRange,
  SliderThumb,
  SliderTrack,
  Switch,
  Toggle,
} from "../../../src/components";
import "../../../src/themes/presets/index.css";
import { mountRoute } from "./_spa";

export function hidden(root: HTMLElement) {
  return mountRoute(root, "/hidden", () => (
    <>
      <Button hidden>Save</Button>
      <Block hidden>Block</Block>
      <Checkbox hidden aria-label="Share" />
      <Switch hidden aria-label="Power" />
      <Grid hidden>Grid</Grid>
      <Button>Visible</Button>
    </>
  ));
}

export function persistentOverlays(root: HTMLElement) {
  return mountRoute(root, "/persistent-overlays", () => (
    <>
      <Dialog>
        <DialogTrigger>Open</DialogTrigger>
        <DialogPortal>
          <DialogOverlay forceMount />
          <DialogContent forceMount aria-label="Dialog">
            <input aria-label="Inside dialog" />
          </DialogContent>
        </DialogPortal>
      </Dialog>
      <Popover>
        <PopoverTrigger>More</PopoverTrigger>
        <PopoverContent forceMount>
          <input aria-label="Inside popover" />
        </PopoverContent>
      </Popover>
      <input aria-label="Outside" />
    </>
  ));
}

export function tallPopover(root: HTMLElement) {
  return mountRoute(root, "/tall-popover", () => (
    <Popover>
      <PopoverTrigger>Show details</PopoverTrigger>
      <PopoverContent>
        {Array.from({ length: 24 }, (_, index) => (
          <div>Event {index + 1}</div>
        ))}
        <Button>Last action</Button>
      </PopoverContent>
    </Popover>
  ));
}

export function presetPopovers(root: HTMLElement) {
  return mountRoute(root, "/preset-popovers", () => (
    <>
      {["light", "dark"].map((mode) => (
        <div data-theme={mode}>
          {["tabby", "ginger", "calico", "torty", "tuxedo"].map((preset) => (
            <div data-theme={preset} style="background:var(--ak-color-bg)">
              <Popover defaultOpen id={`${mode}-${preset}`}>
                <PopoverTrigger>More</PopoverTrigger>
                <PopoverContent>Details</PopoverContent>
              </Popover>
            </div>
          ))}
        </div>
      ))}
    </>
  ));
}

export async function selection(root: HTMLElement) {
  let select!: () => void;
  await mountRoute(root, "/selection", () => {
    const checked = state(false);
    select = () => checked.set(true);
    return (
      <div style="padding:32px">
        <Checkbox checked={checked()} aria-label="Terms" />
        <Toggle pressed={checked()}>Bold</Toggle>
        <RadioGroup value={checked() ? "yes" : "no"} aria-label="Confirm">
          <RadioGroupItem value="yes">Yes</RadioGroupItem>
          <RadioGroupItem value="no">No</RadioGroupItem>
        </RadioGroup>
      </div>
    );
  });
  return { select };
}

export function directions(root: HTMLElement) {
  return mountRoute(root, "/directions", () => (
    <>
      {(["ltr", "rtl"] as const).map((dir) => (
        <div dir={dir} style="width:300px">
          <Switch defaultChecked aria-label="Power" />
          <Slider defaultValue={25}>
            <SliderTrack>
              <SliderRange />
              <SliderThumb aria-label="Volume" />
            </SliderTrack>
          </Slider>
        </div>
      ))}
    </>
  ));
}

export function skeletons(root: HTMLElement) {
  return mountRoute(root, "/skeletons", () => (
    <>
      <Skeleton />
      <Skeleton width={80} height={6} />
      <Skeleton width={80} height="26px" />
    </>
  ));
}
