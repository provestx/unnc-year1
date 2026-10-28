// Follow the public module hierarchy; preserve drafts and browser history.
export async function pausePracticeClock(page) {
  const time = new Date();
  await page.clock.install();
  // Pin Date while pauseAt crosses the protocol boundary, then restore a
  // progressing Date for runFor. No timer deadline or draft advances here.
  await page.clock.setFixedTime(time);
  await page.clock.pauseAt(time);
  await page.clock.setSystemTime(time);
}

export async function navigateWorkbench(page, name) {
  return page
    .locator('[aria-label="主要导航"]')
    .getByRole("link", { name, exact: true })
    .first()
    .click();
}

async function waitCommittedView(page) {
  // Accepted history changes precede the View Transition's React commit.
  // A rejected navigation retains the old history/page pair and needs no retry.
  await page.waitForFunction(() => {
    const location = history.state?.workbenchLocation;
    if (!location) return false;
    const key = `${location.view}:${location.view === "practice" ? location.mode : ""}:${location.troute}:${location.hroute}`;
    if (document.querySelector(".workbench-page")?.dataset.page !== key)
      return false;
    if (location.view !== "practice") return true;
    return (
      document
        .querySelector(
          `[aria-label="主要导航"] a[href="/practice/${location.mode}"][aria-current="page"]`,
        )
        ?.getAttribute("aria-current") === "page"
    );
  });
}
export async function navigateRetainedPractice(page, name) {
  await waitCommittedView(page);
  const click = async (link) => {
    await link.click();
    await waitCommittedView(page);
  };
  const sidebar = page.locator('[aria-label="主要导航"]');
  if (name === "练习记录") {
    return click(sidebar.getByRole("link", { name, exact: true }));
  }
  if (name === "回忆练习" || name === "精细追问") {
    const child = sidebar.getByRole("link", { name, exact: true });
    if (!(await child.isVisible())) {
      await click(
        sidebar.getByRole("link", { name: "回忆练习", exact: true }).first(),
      );
      // A cancelled parent navigation must not be followed by another click.
      if (!(await child.isVisible())) return;
    }
    return click(child);
  }
  await navigateWorkbench(page, name);
  await waitCommittedView(page);
}
