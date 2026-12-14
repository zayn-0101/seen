// 导航层级由页面链接声明，旧书签和菜单栏仍然可以直接打开子页面。
export function setupNavigation(root) {
  const main = [...root.querySelectorAll('.sidebar-nav a.nav-link')]
  const groups = [...root.querySelectorAll('.section-nav')]
  const crumb = root.querySelector('.breadcrumb')
  const views = new Map(main.map(link => [link.hash, link]))
  for (const group of groups) {
    const parent = views.get('#' + group.dataset.section)
    for (const link of group.querySelectorAll('a')) views.set(link.hash, parent)
  }

  return function navigate(hash) {
    const preferences = hash === '#preferences'
    const target = preferences ? '#workspace' : views.has(hash) ? hash : '#today'
    const active = views.get(target)
    const section = active.hash.slice(1)
    for (const link of main) {
      if (link === active) link.setAttribute('aria-current', 'location')
      else link.removeAttribute('aria-current')
    }
    crumb.hidden = false
    crumb.querySelector('strong').textContent = active.textContent.trim()
    for (const group of groups) {
      group.hidden = group.dataset.section !== section
      if (!group.hidden) crumb.hidden = true
      for (const link of group.querySelectorAll('a')) {
        if (link.hash === target) link.setAttribute('aria-current', 'page')
        else link.removeAttribute('aria-current')
      }
    }
    return { key: target.slice(1), preferences }
  }
}
