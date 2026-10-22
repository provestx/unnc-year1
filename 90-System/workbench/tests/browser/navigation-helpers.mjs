// Follow the public module hierarchy; preserve drafts and browser history.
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
