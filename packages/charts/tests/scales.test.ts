import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { createScale, inferScaleType, type ResolvedScale, type ScaleInput } from "../src/scales";

function mappedNumber(scale: ResolvedScale, value: ScaleInput): number {
  const mapped = scale.map(value);
  expect(typeof mapped).toBe("number");
  return mapped as number;
}

function invertedNumber(scale: ResolvedScale, value: number): number {
  const inverted = scale.invert?.(value);
  expect(typeof inverted).toBe("number");
  return inverted as number;
}

describe("scale inference", () => {
  it("should infer channel defaults given mixed missing values when inspecting runtime data", () => {
    expect(inferScaleType([1, null, Number.NaN, 4], "x")).toBe("linear");
    expect(inferScaleType([new Date(0), new Date(Number.NaN)], "x")).toBe("time");
    expect(inferScaleType(["alpha", undefined, "beta"], "y")).toBe("band");
    expect(inferScaleType([1, 2, 3], "color")).toBe("continuous-color");
    expect(inferScaleType(["open", "closed"], "color")).toBe("ordinal-color");
    expect(inferScaleType([], "x")).toBe("linear");
  });
});

describe("continuous coordinate scales", () => {
  it("should reject invalid explicit scale parameters given malformed runtime input", () => {
    expect(() => createScale({ type: "log", domain: [1, 10], range: [0, 1], base: 1 })).toThrow(
      RangeError,
    );
    expect(() =>
      createScale({ type: "power", domain: [0, 10], range: [0, 1], exponent: 0 }),
    ).toThrow(RangeError);
    expect(() =>
      createScale({ type: "symlog", domain: [-1, 1], range: [0, 1], constant: Number.NaN }),
    ).toThrow(RangeError);
    expect(() => createScale({ type: "band", domain: ["a"], range: [0, 1], padding: -1 })).toThrow(
      RangeError,
    );
  });

  it("should preserve signed values given missing observations when deriving a linear domain", () => {
    const scale = createScale({
      name: "signed",
      type: "linear",
      values: [-10, null, 5, Number.NaN],
      range: [0, 150],
    });

    expect(scale.domain).toEqual([-10, 5]);
    expect(scale.omittedValueCount).toBe(2);
    expect(mappedNumber(scale, -10)).toBe(0);
    expect(mappedNumber(scale, 0)).toBe(100);
    expect(mappedNumber(scale, 5)).toBe(150);
    expect(invertedNumber(scale, 100)).toBeCloseTo(0);
    expect(scale.ticks(4)).toEqual([-10, -5, 0, 5]);
  });

  it("should extrapolate or clamp given out-of-domain values when clamp changes", () => {
    const open = createScale({ type: "linear", domain: [0, 10], range: [0, 100] });
    const clamped = createScale({
      type: "linear",
      domain: [0, 10],
      range: [0, 100],
      clamp: true,
    });

    expect(mappedNumber(open, 20)).toBe(200);
    expect(invertedNumber(open, 200)).toBe(20);
    expect(mappedNumber(clamped, 20)).toBe(100);
    expect(invertedNumber(clamped, 200)).toBe(10);
  });

  it("should expand to round boundaries given a rough domain when nice is enabled", () => {
    const scale = createScale({
      type: "linear",
      domain: [0.7, 9.2],
      range: [0, 100],
      nice: 5,
    });

    expect(scale.domain).toEqual([0, 10]);
    expect(scale.ticks(5)).toEqual([0, 2, 4, 6, 8, 10]);
  });

  it("should retain descending domain order given explicit endpoints when mapping and ticking", () => {
    const scale = createScale({ type: "linear", domain: [10, 0], range: [0, 100] });

    expect(scale.domain).toEqual([10, 0]);
    expect(mappedNumber(scale, 10)).toBe(0);
    expect(mappedNumber(scale, 0)).toBe(100);
    expect(scale.ticks(5)).toEqual([10, 8, 6, 4, 2, 0]);
  });

  it("should reverse output direction given an ascending range when reverse is enabled", () => {
    const scale = createScale({
      type: "linear",
      domain: [0, 10],
      range: [0, 100],
      reverse: true,
    });

    expect(scale.range).toEqual([100, 0]);
    expect(mappedNumber(scale, 0)).toBe(100);
    expect(mappedNumber(scale, 10)).toBe(0);
    expect(invertedNumber(scale, 25)).toBeCloseTo(7.5);
  });

  it("should preserve negative symmetry given a power scale when exponentiation is applied", () => {
    const scale = createScale({
      type: "power",
      domain: [-4, 4],
      range: [0, 100],
      exponent: 2,
    });

    expect(mappedNumber(scale, -2)).toBeCloseTo(37.5);
    expect(mappedNumber(scale, 0)).toBe(50);
    expect(mappedNumber(scale, 2)).toBeCloseTo(62.5);
    expect(invertedNumber(scale, 37.5)).toBeCloseTo(-2);
  });

  it("should retain zero and signed extremes given a symlog scale when mapping and inverting", () => {
    const scale = createScale({
      type: "symlog",
      domain: [-99, 99],
      range: [0, 200],
      constant: 1,
    });

    expect(mappedNumber(scale, -99)).toBeCloseTo(0);
    expect(mappedNumber(scale, 0)).toBeCloseTo(100);
    expect(mappedNumber(scale, 99)).toBeCloseTo(200);
    expect(invertedNumber(scale, mappedNumber(scale, -9))).toBeCloseTo(-9);
  });

  it("should omit nonpositive observations given a log scale when deriving its domain", () => {
    const scale = createScale({
      type: "log",
      values: [-5, 0, 1, 10, 100, Number.POSITIVE_INFINITY],
      range: [0, 100],
      unknown: "missing",
    });

    expect(scale.domain).toEqual([1, 100]);
    expect(scale.omittedValueCount).toBe(3);
    expect(mappedNumber(scale, 10)).toBeCloseTo(50);
    expect(scale.map(0)).toBe("missing");
    expect(scale.ticks(3)).toEqual(expect.arrayContaining([1, 10, 100]));
  });

  it("should honor a custom base given a log domain when mapping powers", () => {
    const scale = createScale({
      type: "log",
      domain: [1, 8],
      range: [0, 90],
      base: 2,
    });

    expect(mappedNumber(scale, 2)).toBeCloseTo(30);
    expect(mappedNumber(scale, 4)).toBeCloseTo(60);
    expect(scale.ticks(4)).toEqual([1, 2, 4, 8]);
  });

  it("should round to base powers given an uneven log domain when nice is enabled", () => {
    const scale = createScale({
      type: "log",
      domain: [2, 80],
      range: [0, 100],
      nice: true,
    });

    expect(scale.domain).toEqual([1, 100]);
  });

  it("should derive finite bounds given one hundred thousand values when scanning a large domain", () => {
    const values = Array.from({ length: 100_000 }, (_, index) => index - 50_000);
    const scale = createScale({ type: "linear", values, range: [0, 1] });

    expect(scale.domain).toEqual([-50_000, 49_999]);
    expect(scale.omittedValueCount).toBe(0);
  });

  it("should map finite positions given a domain whose span exceeds Number.MAX_VALUE", () => {
    const scale = createScale({
      type: "linear",
      domain: [-1.7e308, 1.7e308],
      range: [0, 100],
    });

    expect(mappedNumber(scale, -1.7e308)).toBe(0);
    expect(mappedNumber(scale, 0)).toBeCloseTo(50);
    expect(mappedNumber(scale, 1.7e308)).toBe(100);
    expect(invertedNumber(scale, 50)).toBeCloseTo(0);
    expect(scale.ticks(4)).toEqual([-1e308, 0, 1e308]);
  });

  it("should preserve tiny finite observations beside extreme magnitudes", () => {
    const scale = createScale({
      type: "linear",
      values: [-1.7e308, -Number.MIN_VALUE, Number.MIN_VALUE, 1.7e308],
      range: [0, 100],
    });

    for (const value of [-1.7e308, -Number.MIN_VALUE, 0, Number.MIN_VALUE, 1.7e308]) {
      expect(mappedNumber(scale, value), String(value)).toBeTypeOf("number");
      expect(Number.isFinite(mappedNumber(scale, value)), String(value)).toBe(true);
    }
    expect(mappedNumber(scale, 0)).toBeCloseTo(50);
  });
});

describe("time boundary scales", () => {
  it("should map absolute elapsed time across a daylight-saving transition", () => {
    const before = new Date("2026-03-08T01:30:00-05:00");
    const after = new Date("2026-03-08T03:30:00-04:00");
    const midpoint = new Date((before.getTime() + after.getTime()) / 2);
    const scale = createScale({ type: "time", domain: [before, after], range: [0, 100] });

    expect(after.getTime() - before.getTime()).toBe(60 * 60 * 1_000);
    expect(mappedNumber(scale, before)).toBe(0);
    expect(mappedNumber(scale, midpoint)).toBeCloseTo(50);
    expect(mappedNumber(scale, after)).toBe(100);
    const inverted = scale.invert?.(50);
    expect(inverted).toBeInstanceOf(Date);
    expect((inverted as Date).getTime()).toBe(midpoint.getTime());
  });
});

describe("categorical coordinate scales", () => {
  it("should calculate stable positions given a padded band domain when laying out categories", () => {
    const scale = createScale({
      type: "band",
      domain: ["a", "b", "c"],
      range: [0, 300],
      paddingInner: 0.2,
      paddingOuter: 0.1,
    });

    expect(scale.step).toBeCloseTo(100);
    expect(scale.bandwidth).toBeCloseTo(80);
    expect(mappedNumber(scale, "a")).toBeCloseTo(10);
    expect(mappedNumber(scale, "b")).toBeCloseTo(110);
    expect(mappedNumber(scale, "c")).toBeCloseTo(210);
    expect(scale.map("missing")).toBeUndefined();
  });

  it("should reverse category positions given a normal range when reverse is enabled", () => {
    const scale = createScale({
      type: "band",
      domain: ["a", "b", "c"],
      range: [0, 300],
      reverse: true,
    });

    expect(mappedNumber(scale, "a")).toBeCloseTo(200);
    expect(mappedNumber(scale, "c")).toBeCloseTo(0);
    expect(scale.bandwidth).toBeCloseTo(100);
  });

  it("should center points with zero bandwidth given outer padding when mapping categories", () => {
    const scale = createScale({
      type: "point",
      domain: ["a", "b", "c"],
      range: [0, 100],
      padding: 0.5,
    });

    expect(scale.bandwidth).toBe(0);
    expect(scale.step).toBeCloseTo(100 / 3);
    expect(mappedNumber(scale, "a")).toBeCloseTo(100 / 6);
    expect(mappedNumber(scale, "b")).toBeCloseTo(50);
    expect(mappedNumber(scale, "c")).toBeCloseTo(500 / 6);
  });

  it.each([
    { range: [57.3, 898], reverse: false },
    { range: [57.3, 898], reverse: true },
    { range: [898, 57.3], reverse: false },
  ])("places unpadded endpoints exactly on $range with reverse=$reverse", ({ range, reverse }) => {
    // A fractional step can round both endpoints outside the plot.
    const domain = Array.from({ length: 14 }, (_, i) => i);
    const scale = createScale({ type: "point", domain, range, reverse });

    expect(scale.map(0)).toBe(reverse ? range[1] : range[0]);
    expect(scale.map(13)).toBe(reverse ? range[0] : range[1]);
  });

  it("centers a single unpadded point even on a reversed range", () => {
    const scale = createScale({ type: "point", domain: ["only"], range: [300, 10] });
    expect(scale.map("only")).toBe(155);
  });

  it("should compare dates by timestamp given equivalent instances when mapping categories", () => {
    const scale = createScale({
      type: "point",
      domain: [new Date(0), new Date(1_000)],
      range: [0, 100],
    });

    expect(mappedNumber(scale, new Date(0))).toBe(0);
    expect(mappedNumber(scale, new Date(1_000))).toBe(100);
  });
});

describe("local time ticks around daylight saving", () => {
  beforeEach(() => vi.stubEnv("TZ", "America/New_York"));
  afterEach(() => vi.unstubAllEnvs());

  function ticks(start: string, stop: string, count: number, nice = false) {
    const scale = createScale({
      type: "time",
      domain: [new Date(start), new Date(stop)],
      range: [0, 100],
      nice: nice ? count : false,
    });
    return (scale.ticks(count) as readonly Date[]).map((tick) =>
      tick.toISOString().slice(5, 16).replace("T", " "),
    );
  }

  it("should stay inside a domain in the repeated autumn hour", () => {
    expect(ticks("2026-11-01T06:05Z", "2026-11-01T06:55Z", 10)).toEqual(
      [
        "06:05",
        "06:10",
        "06:15",
        "06:20",
        "06:25",
        "06:30",
        "06:35",
        "06:40",
        "06:45",
        "06:50",
        "06:55",
      ].map((time) => `11-01 ${time}`),
    );
    expect(ticks("2026-11-01T05:40Z", "2026-11-01T06:40Z", 4)).toEqual([
      "11-01 05:45",
      "11-01 06:00",
      "11-01 06:15",
      "11-01 06:30",
    ]);
  });

  it("should tick both occurrences of the repeated hour", () => {
    expect(ticks("2026-11-01T04:30Z", "2026-11-01T07:30Z", 7)).toEqual(
      ["04:30", "05:00", "05:30", "06:00", "06:30", "07:00", "07:30"].map(
        (time) => `11-01 ${time}`,
      ),
    );
  });

  it("should keep multi-hour ticks on local boundaries across both transitions", () => {
    // Local 00:00, 03:00, 06:00 and 09:00.
    expect(ticks("2026-11-01T04:00Z", "2026-11-01T14:00Z", 4)).toEqual([
      "11-01 04:00",
      "11-01 08:00",
      "11-01 11:00",
      "11-01 14:00",
    ]);
    expect(ticks("2026-03-08T05:00Z", "2026-03-08T13:00Z", 3)).toEqual([
      "03-08 05:00",
      "03-08 07:00",
      "03-08 10:00",
      "03-08 13:00",
    ]);
  });

  it("should contain the data when a nice domain lies in the repeated hour", () => {
    const result = ticks("2026-11-01T06:07Z", "2026-11-01T06:52Z", 3, true);

    expect([result[0], result[result.length - 1]]).toEqual(["11-01 06:00", "11-01 07:00"]);
  });
});

describe("time boundaries around clock changes", () => {
  afterEach(() => vi.unstubAllEnvs());

  function scaleOf(zone: string, start: number, stop: number, nice: false | number = false) {
    vi.stubEnv("TZ", zone);
    return createScale({
      type: "time",
      domain: [new Date(start), new Date(stop)],
      range: [0, 100],
      nice,
    });
  }
  const times = (values: unknown) => (values as readonly Date[]).map(Number);
  const iso = (values: unknown) =>
    times(values).map((time) => new Date(time).toISOString().slice(5, 16).replace("T", " "));

  it("should keep the data inside a nice domain that ends after the spring change", () => {
    const start = Date.parse("2026-03-28T10:35Z");
    const stop = Date.parse("2026-03-29T01:11Z");

    const [minimum, maximum] = times(scaleOf("Europe/London", start, stop, 5).domain);

    expect(minimum).toBeLessThanOrEqual(start);
    expect(maximum).toBeGreaterThanOrEqual(stop);
  });

  it.each([
    ["Europe/London", "2026-03-29T01:30Z", "2026-03-29T12:00Z"],
    ["Europe/Dublin", "2026-03-29T01:30Z", "2026-03-29T12:00Z"],
    ["America/New_York", "2026-03-08T07:30Z", "2026-03-08T18:00Z"],
  ])("should not tick before the domain in %s", (zone, start, stop) => {
    const ticks = times(scaleOf(zone, Date.parse(start), Date.parse(stop)).ticks(5));

    expect(ticks.length).toBeGreaterThan(0);
    expect(Math.min(...ticks)).toBeGreaterThanOrEqual(Date.parse(start));
  });

  it("should tick the moment a skipped local midnight passes", () => {
    const scale = scaleOf(
      "America/Havana",
      Date.parse("2026-03-07T17:30Z"),
      Date.parse("2026-03-08T10:30Z"),
    );

    expect(iso(scale.ticks(2))).toEqual(["03-08 05:00"]);
  });

  it("should restart two-day ticks with each month", () => {
    const scale = scaleOf("UTC", Date.UTC(2026, 2, 27), Date.UTC(2026, 3, 4));

    expect(iso(scale.ticks(4))).toEqual(
      ["03-27", "03-29", "03-31", "04-01", "04-03"].map((day) => `${day} 00:00`),
    );
  });

  it.each([
    "America/Havana",
    "America/New_York",
    "America/Santiago",
    "America/Sao_Paulo",
    "America/Goose_Bay",
    "America/St_Johns",
    "Asia/Beirut",
    "Asia/Kathmandu",
    "Australia/Lord_Howe",
    "Europe/Dublin",
    "Europe/London",
    "Pacific/Apia",
    "Pacific/Chatham",
    "UTC",
  ])("should keep ticks and nice domains consistent over random domains in %s", (zone) => {
    vi.stubEnv("TZ", zone);
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    // Every instant in these years at which the zone changes its clocks.
    const changes: number[] = [Date.UTC(2026, 5, 1)];
    for (const year of [2010, 2011, 2018, 2026]) {
      let offset = new Date(Date.UTC(year, 0, 1)).getTimezoneOffset();
      for (let time = Date.UTC(year, 0, 1); time < Date.UTC(year + 1, 0, 1); time += 900_000) {
        const next = new Date(time).getTimezoneOffset();
        if (next !== offset) changes.push(time);
        offset = next;
      }
    }
    const spans = [5e2, 4e4, 18e5, 72e5, 2e7, 4e7, 7e7, 1.2e8, 3e8, 1e9, 4e9, 4e10];
    const failures: string[] = [];

    for (const change of changes) {
      for (let run = 0; run < 100; run += 1) {
        const span = Math.round(spans[run % spans.length]! * (0.5 + random()));
        const start = Math.floor(change - span * random() + (random() - 0.5) * 7_200_000);
        const stop = start + span;
        const count = [2, 5, 10, 20][run % 4]!;
        const fail = (problem: string) =>
          failures.push(`${problem}: ${new Date(start).toISOString()} +${span} count ${count}`);

        const ticks = times(scaleOf(zone, start, stop).ticks(count));
        if (ticks.some((time) => time < start || time > stop)) fail("tick outside domain");
        if (ticks.some((time, i) => i > 0 && time <= ticks[i - 1]!)) fail("ticks out of order");
        // With five or more ticks requested, the interval is well inside the span.
        if (count >= 5 && ticks.length === 0) fail("no ticks");

        const [minimum, maximum] = times(scaleOf(zone, start, stop, count).domain);
        if (minimum! > start || maximum! < stop) fail("nice domain loses data");
      }
    }

    expect(failures.slice(0, 5)).toEqual([]);
  });
});

describe("time scales", () => {
  it("should align local calendar ticks given uneven local times when nice is enabled", () => {
    const start = new Date(2024, 0, 1, 1, 20);
    const stop = new Date(2024, 0, 1, 5, 40);
    const scale = createScale({ type: "time", domain: [start, stop], range: [0, 100], nice: 5 });
    const domain = scale.domain as readonly Date[];
    const ticks = scale.ticks(5) as readonly Date[];

    expect(domain[0]?.getHours()).toBe(1);
    expect(domain[0]?.getMinutes()).toBe(0);
    expect(domain[1]?.getHours()).toBe(6);
    expect(domain[1]?.getMinutes()).toBe(0);
    expect(ticks.every((tick) => tick.getMinutes() === 0)).toBe(true);
  });

  it("should align UTC calendar ticks given uneven timestamps when utc is selected", () => {
    const start = new Date(Date.UTC(2024, 0, 1, 1, 20));
    const stop = new Date(Date.UTC(2024, 0, 1, 5, 40));
    const scale = createScale({ type: "utc", domain: [start, stop], range: [0, 100], nice: 5 });
    const domain = scale.domain as readonly Date[];
    const ticks = scale.ticks(5) as readonly Date[];

    expect(domain[0]?.getUTCHours()).toBe(1);
    expect(domain[0]?.getUTCMinutes()).toBe(0);
    expect(domain[1]?.getUTCHours()).toBe(6);
    expect(domain[1]?.getUTCMinutes()).toBe(0);
    expect(ticks.every((tick) => tick.getUTCMinutes() === 0)).toBe(true);
  });

  it("should round-trip dates given a reversed numeric range when mapping and inverting", () => {
    const start = new Date(Date.UTC(2024, 0, 1));
    const stop = new Date(Date.UTC(2024, 0, 11));
    const middle = new Date(Date.UTC(2024, 0, 6));
    const scale = createScale({ type: "utc", domain: [start, stop], range: [100, 0] });
    const inverted = scale.invert?.(50);

    expect(mappedNumber(scale, middle)).toBeCloseTo(50);
    expect(inverted).toBeInstanceOf(Date);
    expect((inverted as Date).getTime()).toBe(middle.getTime());
  });
});

describe("color scales", () => {
  it("should keep the renderer fallback palette aligned with the stylesheet contract", () => {
    const domain = Array.from({ length: 10 }, (_, index) => `series-${index + 1}`);
    const scale = createScale({ type: "ordinal-color", domain, range: [] });

    expect(domain.map((value) => scale.map(value))).toEqual([
      "#2563eb",
      "#bb8800",
      "#dd0044",
      "#889988",
      "#bb3399",
      "#cc3300",
      "#aa6644",
      "#5599cc",
      "#bb00bb",
      "#9900ff",
    ]);
  });
  it("should cycle a fixed palette given unique categories when mapping ordinal colors", () => {
    const scale = createScale({
      type: "ordinal-color",
      values: ["open", "closed", "open", null],
      range: ["red", "blue"],
      unknown: "transparent",
    });

    expect(scale.domain).toEqual(["open", "closed"]);
    expect(scale.omittedValueCount).toBe(1);
    expect(scale.map("open")).toBe("red");
    expect(scale.map("closed")).toBe("blue");
    expect(scale.map("pending")).toBe("transparent");
    expect(scale.ticks()).toEqual(["open", "closed"]);
  });

  it("should reverse palette assignment given ordinal categories when reverse is enabled", () => {
    const scale = createScale({
      type: "ordinal-color",
      domain: ["open", "closed"],
      range: ["red", "blue"],
      reverse: true,
    });

    expect(scale.map("open")).toBe("blue");
    expect(scale.map("closed")).toBe("red");
  });

  it("should interpolate RGB channels given a numeric domain when mapping continuous colors", () => {
    const scale = createScale({
      type: "continuous-color",
      domain: [0, 100],
      range: ["#000000", "#ffffff"],
      unknown: "transparent",
    });

    expect(scale.map(0)).toBe("#000000");
    expect(scale.map(50)).toBe("rgb(128, 128, 128)");
    expect(scale.map(100)).toBe("#ffffff");
    expect(scale.map("invalid")).toBe("transparent");
    expect(scale.ticks(5)).toEqual([0, 20, 40, 60, 80, 100]);
  });

  it("should parse percentage alpha and honor unclamped extrapolation given RGB colors", () => {
    const alpha = createScale({
      type: "continuous-color",
      domain: [0, 1],
      range: ["rgb(0 0 0 / 0%)", "rgb(100% 100% 100% / 100%)"],
    });
    const extrapolated = createScale({
      type: "continuous-color",
      domain: [0, 100],
      range: ["rgb(0, 100, 0)", "rgb(100, 0, 0)"],
      clamp: false,
    });

    expect(alpha.map(0.5)).toBe("rgba(128, 128, 128, 0.5)");
    expect(extrapolated.map(150)).toBe("rgb(150, 0, 0)");
  });

  it("should use date ticks given temporal values when mapping continuous colors", () => {
    const start = new Date(Date.UTC(2024, 0, 1));
    const stop = new Date(Date.UTC(2024, 0, 3));
    const middle = new Date(Date.UTC(2024, 0, 2));
    const scale = createScale({
      type: "continuous-color",
      values: [start, stop],
      range: ["blue", "red"],
    });

    expect(scale.map(middle)).toBe("rgb(128, 0, 128)");
    expect(scale.ticks(3).every((tick) => tick instanceof Date)).toBe(true);
  });
});

describe("resolved scale contract", () => {
  it("should expose frozen configuration given a resolved scale when consumers inspect it", () => {
    const scale = createScale({
      name: "immutable",
      type: "linear",
      domain: [0, 1],
      range: [0, 10],
    });

    expect(Object.isFrozen(scale)).toBe(true);
    expect(Object.isFrozen(scale.domain)).toBe(true);
    expect(Object.isFrozen(scale.range)).toBe(true);
    expect(Object.isFrozen(scale.ticks())).toBe(true);
    expect(scale.name).toBe("immutable");
  });

  it("should reject incompatible output types given coordinate scales when resolving ranges", () => {
    expect(() => createScale({ type: "linear", domain: [0, 1], range: ["red", "blue"] })).toThrow(
      "numeric range",
    );
    expect(() => createScale({ type: "ordinal-color", domain: ["a"], range: [0, 1] })).toThrow(
      "string range",
    );
  });
});

describe("narrow domains", () => {
  it.each([
    [0.3, 0.7],
    [0.6, 1.2],
    [-0.7, -0.3],
    [0.7, 0.3],
  ])("should keep a nice domain of %s to %s that already ends on ticks", (start, stop) => {
    const scale = createScale({ type: "linear", domain: [start, stop], range: [0, 1], nice: true });
    expect(scale.domain).toEqual([start, stop]);
  });

  it.each([
    [{ domain: [2.1, 2.2] }, [2.1, 2.12, 2.14, 2.16, 2.18, 2.2]],
    [{ domain: [2.2, 2.1] }, [2.2, 2.18, 2.16, 2.14, 2.12, 2.1]],
    [{ domain: [2.1, 3.5] }, [2.2, 2.4, 2.6, 2.8, 3, 3.2, 3.4]],
    [{ domain: [2.1, 2.2], base: Math.E }, [2.1, 2.12, 2.14, 2.16, 2.18, 2.2]],
  ])("should tick a log scale that holds under two multiples: %o", (options, expected) => {
    const scale = createScale({ type: "log", range: [0, 1], ...options });
    const ticks = scale.ticks(5);
    expect(ticks).toEqual(expected);
  });

  it("should keep the multiples of a log domain that holds two or more", () => {
    const scale = createScale({ type: "log", domain: [1.5, 3.5], range: [0, 1] });
    expect(scale.ticks(5)).toEqual([2, 3]);
  });
});

describe("nice linear domains", () => {
  const nice = (start: number, stop: number, count: number) =>
    createScale({ type: "linear", domain: [start, stop], range: [0, 1], nice: count })
      .domain as number[];

  it("should not move inwards where a step is near the precision of the values", () => {
    const [low, high] = nice(1e15 + 0.5, 1e15 + 3, 5);
    expect(low).toBeLessThanOrEqual(1e15 + 0.5);
    expect(high).toBeGreaterThanOrEqual(1e15 + 3);
  });

  it("should contain random domains of every size", () => {
    // A small linear congruential generator, so that a failure repeats.
    let seed = 1;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    const size = () => (random() - 0.5) * 10 ** Math.floor(random() * 617 - 308);
    const lost: unknown[] = [];
    for (let round = 0; round < 20_000; round += 1) {
      const start = size();
      // Half of the domains are narrow next to their distance from zero.
      const stop = round % 2 ? size() : start + start * random() * 10 ** -Math.floor(random() * 17);
      const count = 1 + Math.floor(random() * 12);
      const [first, last] = nice(start, stop, count);
      const low = Math.min(first!, last!);
      const high = Math.max(first!, last!);
      if (!(low <= Math.min(start, stop) && high >= Math.max(start, stop)))
        lost.push({ start, stop, count, domain: [first, last] });
    }
    expect(lost.slice(0, 3)).toEqual([]);
  });
});
