// Simulated checkouts, July 13–19, 2026. Each row covers the store's trading
// day in two-hour blocks, beginning at 08:00 UTC.
const week = [
  { day: "Mon", blocks: [56, 82, 104, 83, 119, 141, 112, 72] },
  { day: "Tue", blocks: [66, 91, 108, 88, 134, 152, 119, 68] },
  { day: "Wed", blocks: [62, 87, 112, 89, 141, 159, 125, 65] },
  { day: "Thu", blocks: [70, 99, 119, 94, 150, 160, 126, 72] },
  { day: "Fri", blocks: [84, 119, 146, 123, 156, 235, 198, 109] },
  { day: "Sat", blocks: [60, 79, 768, 122, 138, 177, 113, 73] },
  { day: "Sun", blocks: [95, 121, 168, 148, 181, 220, 157, 110] },
];

export const demand = week.flatMap(({ day, blocks }) =>
  blocks.map((orders, index) => ({
    day,
    time: `${String(8 + index * 2).padStart(2, "0")}:00`,
    orders,
  })),
);

// Compare all mobile checkouts with the web, then split mobile by platform.
export const sales = [
  { day: "Thu", Web: 450, iOS: 260, Android: 180 },
  { day: "Fri", Web: 620, iOS: 330, Android: 220 },
  { day: "Sat", Web: 760, iOS: 450, Android: 320 },
  { day: "Sun", Web: 610, iOS: 320, Android: 270 },
];
export const launch = sales.find(({ day }) => day === "Sat")!;
export const launchOrders = launch.Web + launch.iOS + launch.Android;

// Five-minute windows beginning at noon on launch day.
const forecast = [
  [28, 41, 31],
  [32, 46, 36],
  [35, 51, 44],
  [38, 53, 49],
  [38, 56, 45],
  [40, 57, 52],
  [42, 61, 58],
  [44, 65, 77],
  [47, 66, 69],
  [49, 68, 58],
  [46, 65, 55],
  [41, 60, 48],
] as const;
export const traffic = forecast.map(([low, high, orders], index) => ({
  minute: index * 5,
  low,
  high,
  orders,
}));
export const peak = traffic.reduce((highest, row) => (row.orders > highest.orders ? row : highest));
export const firstHour = traffic.reduce((sum, row) => sum + row.orders, 0);
export const aboveForecast = traffic.reduce(
  (sum, row) => sum + Math.max(0, row.orders - row.high),
  0,
);
