import { expect, test, waitForHydration } from "./fixture";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  clickThroughPaint,
  componentHostStats,
  linearSlope,
  takeHeapSnapshot,
  usedHeapBytes,
} from "./performance-helpers";

test.use({ trace: "off" });

test("should keep five workspace journeys responsive without forced collection", async ({
  page,
  principalEmail,
}, testInfo) => {
  test.setTimeout(60_000);
  const errors: string[] = [];
  const actionSamples: Array<{ cycle: number; route: "logs" | "metrics"; durationMs: number }> = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(error.stack ?? error.message));
  await page.addInitScript(() => {
    const target = globalThis as typeof globalThis & { __destroyerLongTasks?: number[] };
    target.__destroyerLongTasks = [];
    if (PerformanceObserver.supportedEntryTypes.includes("longtask")) {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) target.__destroyerLongTasks?.push(entry.duration);
      }).observe({ entryTypes: ["longtask"] });
    }
  });

  await page.goto("/signup");
  await waitForHydration(page);
  await page.getByLabel("Email").fill(principalEmail);
  await page.getByLabel("Password").fill("correct horse battery staple");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/logs$/);
  await page.evaluate(() => {
    const target = globalThis as typeof globalThis & { __destroyerLongTasks?: number[] };
    target.__destroyerLongTasks = [];
  });

  const profileSession = process.env.DESTROYER_CPU_PROFILE
    ? await page.context().newCDPSession(page)
    : undefined;
  if (profileSession) {
    await profileSession.send("Profiler.enable");
    await profileSession.send("Profiler.start");
  }

  for (let cycle = 0; cycle < 5; cycle += 1) {
    actionSamples.push({
      cycle: cycle + 1,
      route: "metrics",
      durationMs: await clickThroughPaint(page.locator('a[href="/metrics"]')),
    });
    await expect(page.getByRole("heading", { name: "Metrics" })).toBeVisible();
    actionSamples.push({
      cycle: cycle + 1,
      route: "logs",
      durationMs: await clickThroughPaint(page.locator('a[href="/logs"]').first()),
    });
    await expect(page.getByRole("heading", { name: "Logs" })).toBeVisible();
  }

  if (profileSession) {
    const { profile: cpuProfile } = await profileSession.send("Profiler.stop");
    await writeFile(
      testInfo.outputPath("operations-workspace.cpuprofile"),
      JSON.stringify(cpuProfile),
    );
    await profileSession.detach();
  }

  const longTasks = await page.evaluate(
    () =>
      (globalThis as typeof globalThis & { __destroyerLongTasks?: number[] })
        .__destroyerLongTasks ?? [],
  );
  const actionDurationsMs = actionSamples.map((sample) => sample.durationMs);
  const totalBlockingTimeMs = longTasks.reduce(
    (total, duration) => total + Math.max(0, duration - 50),
    0,
  );
  const profile = {
    actionSamples,
    maxActionMs: Math.max(...actionDurationsMs),
    longTasks,
    maxLongTaskMs: Math.max(0, ...longTasks),
    totalBlockingTimeMs,
    averageBlockingTimeMs: totalBlockingTimeMs / actionSamples.length,
    errors,
  };
  const profilePath = testInfo.outputPath("operations-workspace-responsiveness.json");
  await writeFile(profilePath, `${JSON.stringify(profile, null, 2)}\n`);
  await testInfo.attach("operations-workspace-responsiveness", {
    path: profilePath,
    contentType: "application/json",
  });
  expect(errors).toEqual([]);
  // Two paints include renderer scheduling on shared runners. Keep that wall time
  // bounded, then use the page's long-task ledger to gate attributable blocking.
  expect(profile.maxActionMs).toBeLessThan(200);
  expect(profile.maxLongTaskMs).toBeLessThan(150);
  expect(profile.averageBlockingTimeMs).toBeLessThan(50);
});

test.describe("workspace route heap retention", () => {
  test("@regression should return workspace route generations to a stable heap plateau (askrjs/askr#374)", async ({
    page,
    principalEmail,
  }, testInfo) => {
    test.info().annotations.push({
      type: "regression",
      description: "Quarantined by askrjs/askr#374 with forced-GC and component-host ledgers.",
    });
    test.setTimeout(90_000);
    const measuredCycles = Number(process.env.DESTROYER_JOURNEY_CYCLES ?? 10);
    const warmupCycles = 2;
    const errors: string[] = [];
    let stage = "startup";
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(`${stage}: ${message.text()}`);
    });
    page.on("pageerror", (error) => errors.push(`${stage}: ${error.stack ?? error.message}`));
    await page.addInitScript(() => {
      const target = globalThis as typeof globalThis & {
        __destroyerLongTasks?: number[];
        __destroyerLongTaskEntries?: Array<{ startTime: number; duration: number }>;
      };
      target.__destroyerLongTasks = [];
      target.__destroyerLongTaskEntries = [];
      if (PerformanceObserver.supportedEntryTypes.includes("longtask")) {
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            target.__destroyerLongTasks?.push(entry.duration);
            target.__destroyerLongTaskEntries?.push({
              startTime: entry.startTime,
              duration: entry.duration,
            });
          }
        }).observe({ entryTypes: ["longtask"] });
      }
    });

    await page.goto("/signup");
    await page.getByLabel("Email").fill(principalEmail);
    await page.getByLabel("Password").fill("correct horse battery staple");
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page).toHaveURL(/\/logs$/);
    await expect(page.getByRole("heading", { name: "Logs" })).toBeVisible();

    await page.getByLabel("Filter log events").fill("router");
    await expect(page).toHaveURL(/\/logs\?search=router$/);
    await page.getByLabel("Filter log events").fill("");
    if (await page.getByRole("button", { name: "Resume live stream" }).isVisible()) {
      await page.getByRole("button", { name: "Resume live stream" }).click();
    }
    await page.getByRole("button", { name: "Pause live stream" }).click();
    await expect(page.getByText("Paused", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Resume live stream" }).click();

    // Warm the chart, settings, docs, and virtualized logs routes before taking
    // the heap baseline so module and style caches are not mistaken for leaks.
    await page.locator('a[href="/metrics"]').click();
    await expect(page.getByRole("heading", { name: "Metrics" })).toBeVisible();
    await page.locator('a[href="/settings"]').first().click();
    await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
    await expect(page.getByLabel("Display name")).toBeVisible();
    await page.locator('a[href="/settings/security"]').click();
    await expect(page.getByRole("slider", { name: "Session timeout in minutes" })).toBeVisible();
    await page.locator('a[href="/docs"]').first().click();
    await expect(page.getByText("Full-width documentation shell")).toBeVisible();
    await page.locator('a[href="/logs"]').first().click();
    await expect(page.getByRole("heading", { name: "Logs" })).toBeVisible();

    const session = await page.context().newCDPSession(page);
    await session.send("Performance.enable");
    const snapshotDirectory = process.env.DESTROYER_HEAP_SNAPSHOT_DIR;
    if (snapshotDirectory) await mkdir(snapshotDirectory, { recursive: true });
    let initialHeapBytes = 0;
    const actionDurationsMs: number[] = [];
    const actionIntervals: Array<{ stage: string; startTime: number; endTime: number }> = [];
    const forcedGcIntervals: Array<{ stage: string; startTime: number; endTime: number }> = [];
    // Keep interval data outside the page's measured heap. These timestamps
    // describe observations; they never exclude a task from the strict budgets.
    const measureAction = async (
      locator: Parameters<typeof clickThroughPaint>[0],
      actionStage: string,
    ) => {
      const startTime = await page.evaluate(() => performance.now());
      const duration = await clickThroughPaint(locator);
      const endTime = await page.evaluate(() => performance.now());
      actionIntervals.push({ stage: actionStage, startTime, endTime });
      return duration;
    };
    const measureHeapBytes = async (checkpointStage: string) => {
      const startTime = await page.evaluate(() => performance.now());
      const bytes = await usedHeapBytes(session);
      const endTime = await page.evaluate(() => performance.now());
      forcedGcIntervals.push({ stage: checkpointStage, startTime, endTime });
      return bytes;
    };
    const heapBytesByCycle: number[] = [];
    const heapCheckpoints: Array<{
      stage: string;
      bytes: number;
      uniqueInstances: number;
      hostReferences: number;
      elementHostReferences: number;
      commentHostReferences: number;
    }> = [];
    const recordHeapCheckpoint = async (checkpointStage: string) => {
      heapCheckpoints.push({
        stage: checkpointStage,
        bytes: await measureHeapBytes(checkpointStage),
        ...(await componentHostStats(page)),
      });
    };

    for (let cycle = 0; cycle < warmupCycles + measuredCycles; cycle++) {
      const measuredCycle = cycle - warmupCycles;
      if (measuredCycle === 0) {
        initialHeapBytes = await measureHeapBytes("baseline");
        if (snapshotDirectory)
          await takeHeapSnapshot(session, join(snapshotDirectory, "before.heapsnapshot"));
      }
      stage = `cycle ${cycle + 1} logs to metrics`;
      actionDurationsMs.push(await measureAction(page.locator('a[href="/metrics"]'), stage));
      await expect(page.getByRole("heading", { name: "Metrics" })).toBeVisible();
      if (measuredCycle >= 0) await recordHeapCheckpoint(`${measuredCycle + 1}:metrics`);

      stage = `cycle ${cycle + 1} metrics to settings`;
      actionDurationsMs.push(
        await measureAction(page.locator('a[href="/settings"]').first(), stage),
      );
      await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
      await expect(page.getByLabel("Display name")).toBeVisible();
      stage = `cycle ${cycle + 1} settings to workspace`;

      actionDurationsMs.push(
        await measureAction(page.locator('a[href="/settings/workspace"]'), stage),
      );
      await expect(page.getByRole("heading", { name: "Workspace", exact: true })).toBeVisible();
      stage = `cycle ${cycle + 1} workspace dialog`;
      await page.getByRole("button", { name: "Open invite actions" }).click();
      await page.getByRole("menuitem", { name: "Reset active link" }).click();
      await expect(page.getByRole("alertdialog")).toBeVisible();
      await page.getByRole("button", { name: "Cancel" }).click();
      await expect(page.getByRole("alertdialog")).toHaveCount(0);
      if (measuredCycle >= 0) await recordHeapCheckpoint(`${measuredCycle + 1}:workspace`);

      stage = `cycle ${cycle + 1} workspace to docs`;
      actionDurationsMs.push(await measureAction(page.locator('a[href="/docs"]').first(), stage));
      await expect(page.getByText("Full-width documentation shell")).toBeVisible();
      stage = `cycle ${cycle + 1} docs section`;
      await page.locator('a[href="/docs/components"]').first().click();
      await expect(page).toHaveURL(/\/docs\/components$/);
      if (measuredCycle >= 0) await recordHeapCheckpoint(`${measuredCycle + 1}:docs`);

      stage = `cycle ${cycle + 1} docs to logs`;
      actionDurationsMs.push(await measureAction(page.locator('a[href="/logs"]').first(), stage));
      await expect(page.getByRole("heading", { name: "Logs" })).toBeVisible();
      await expect(page.getByLabel("Recent log stream")).toBeVisible();
      await expect(page.getByLabel("Log event details")).toBeVisible();
      if (measuredCycle >= 0) {
        const bytes = await measureHeapBytes(`${measuredCycle + 1}:logs`);
        heapBytesByCycle.push(bytes);
        heapCheckpoints.push({
          stage: `${measuredCycle + 1}:logs`,
          bytes,
          ...(await componentHostStats(page)),
        });
      }
    }

    const finalHeapBytes = heapBytesByCycle.at(-1) ?? initialHeapBytes;
    if (snapshotDirectory)
      await takeHeapSnapshot(session, join(snapshotDirectory, "after.heapsnapshot"));
    await session.detach();
    const { longTasks, longTaskEntries } = await page.evaluate(() => {
      const target = globalThis as typeof globalThis & {
        __destroyerLongTasks?: number[];
        __destroyerLongTaskEntries?: Array<{ startTime: number; duration: number }>;
      };
      return {
        longTasks: target.__destroyerLongTasks ?? [],
        longTaskEntries: target.__destroyerLongTaskEntries ?? [],
      };
    });

    const profile = {
      warmupCycles,
      measuredCycles,
      initialHeapBytes,
      finalHeapBytes,
      heapGrowthBytes: finalHeapBytes - initialHeapBytes,
      heapBytesByCycle,
      measuredSlopeBytesPerCycle: linearSlope(heapBytesByCycle.slice(2, 10)),
      heapCheckpoints,
      maxActionMs: Math.max(...actionDurationsMs),
      actionDurationsMs,
      longTaskCount: longTasks.length,
      maxLongTaskMs: Math.max(0, ...longTasks),
      longTasksMs: longTasks.reduce((total, duration) => total + duration, 0),
      longTaskEntries,
      actionIntervals,
      forcedGcIntervals,
      observationScope:
        "Signup, initial route warmup, all journey cycles and forced collection remain included.",
      errors,
    };
    const profilePath = testInfo.outputPath("operations-workspace-profile.json");
    await writeFile(profilePath, `${JSON.stringify(profile, null, 2)}\n`);
    await testInfo.attach("operations-workspace-profile", {
      path: profilePath,
      contentType: "application/json",
    });

    expect(errors).toEqual([]);
    // Wall time includes shared-runner scheduling, as in the responsiveness test above.
    expect(profile.maxActionMs).toBeLessThan(200);
    expect(profile.maxLongTaskMs).toBeLessThan(100);
    expect(profile.heapGrowthBytes).toBeLessThanOrEqual(
      Math.max(1_000_000, initialHeapBytes * 0.15),
    );
    expect(profile.measuredSlopeBytesPerCycle).toBeLessThanOrEqual(100_000);
    for (const route of ["metrics", "workspace", "docs", "logs"]) {
      const plateaus = heapCheckpoints.filter((sample) => sample.stage.endsWith(`:${route}`));
      expect(plateaus.at(-1)?.uniqueInstances).toBe(plateaus[0]?.uniqueInstances);
      expect(plateaus.at(-1)?.hostReferences).toBe(plateaus[0]?.hostReferences);
      expect(plateaus.at(-1)?.elementHostReferences).toBe(plateaus[0]?.elementHostReferences);
      expect(plateaus.at(-1)?.commentHostReferences).toBe(plateaus[0]?.commentHostReferences);
    }
  });
});
