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
  const links = (label) =>
    page.getByRole("link", { name: label, exact: true }).first();
  if (name === "课程与资料") {
    if (await links("课程资料").isVisible()) return links("课程资料").click();
    const before = page.url();
    await links("课程与资料").click();
    // A rejected leave prompt must not be followed by a second navigation.
    if (page.url() === before) return;
    return links("课程资料").click();
  }
  if (name === "处理队列") {
    if (!(await links(name).isVisible())) await links("课程与资料").click();
    return links(name).click();
  }
  if (name === "练习记录") {
    const button = page.getByRole("button", { name, exact: true }).first();
    if (!(await button.isVisible())) await links("回忆练习").click();
    return button.click();
  }
  return links(name).click();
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
          `.practice-sub-menu a[href="/practice/${location.mode}"]`,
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
    const history = page
      .locator(".page-heading")
      .getByRole("button", { name, exact: true });
    if (!(await history.isVisible())) {
      await navigateRetainedPractice(page, "回忆练习");
      if (
        (await page.evaluate(() => history.state?.workbenchLocation?.view)) !==
        "practice"
      )
        return;
    }
    return click(history);
  }
  if (name === "回忆练习" || name === "精细追问") {
    const child = sidebar
      .locator(".practice-sub-menu")
      .getByRole("link", { name, exact: true });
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
