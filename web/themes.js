// 内置色板。网页、首屏样式和菜单栏面板均从这里取色。
export const themes = [
  {
    id: 'grove', name: '松林暖白',
    light: {
      bg: '#fbfaf6', surface: '#fffffd', surfaceSoft: '#f0f1e9',
      ink: '#252c2a', muted: '#565f5b', faint: '#626c65', line: '#dddfd5', lineStrong: '#818c83',
      sidebar: '#e5ebe4', sidebarInk: '#1f382f', sidebarMuted: '#455c51',
      picked: '#cdded2', pickedInk: '#104532', mark: '#a14c1d',
      accent: '#215c49', onAccent: '#fffffb', accentInk: '#1e604b',
      sky: '#eaf0e5', skyInk: '#1b392f', skyMuted: '#455f53',
      sun: '#e79b57', bird: '#496b5d', ridge: '#c8d9c7', slope: '#a7c2b2',
      hill: '#81a694', water: '#eee8d4', pine: '#507e69', fir: '#295445',
    },
    dark: {
      bg: '#1b1d20', surface: '#282c2e', surfaceSoft: '#303638',
      ink: '#f1f1e9', muted: '#bdc7c3', faint: '#a9b6b1', line: '#424b4a', lineStrong: '#7d8e89',
      sidebar: '#14191a', sidebarInk: '#eff4ee', sidebarMuted: '#b6c7c1',
      picked: '#2a413b', pickedInk: '#e8fbef', mark: '#f4aa73',
      accent: '#a1d7bb', onAccent: '#112f25', accentInk: '#a5dbbd',
      sky: '#253933', skyInk: '#eff6ee', skyMuted: '#becec3',
      sun: '#f1b983', bird: '#98b4aa', ridge: '#344e48', slope: '#40635a',
      hill: '#4a7666', water: '#809887', pine: '#305749', fir: '#18362f',
    },
  },
  {
    id: 'pine', name: '松绿与雾白',
    light: {
      bg: '#f6f8f7', surface: '#ffffff', surfaceSoft: '#edf3f1',
      ink: '#202d30', muted: '#526360', faint: '#5e716e', line: '#d8e1dd', lineStrong: '#7d928c',
      sidebar: '#193b38', sidebarInk: '#f7fbf9', sidebarMuted: '#c0d6cf',
      picked: '#315851', pickedInk: '#f8fffb', mark: '#ffad78',
      accent: '#146452', onAccent: '#ffffff', accentInk: '#116653',
      sky: '#dfefe8', skyInk: '#143d35', skyMuted: '#45635a',
      sun: '#f8a26b', bird: '#416d5f', ridge: '#b8d8cd', slope: '#94bdad',
      hill: '#6ba396', water: '#e0eee2', pine: '#3a7b6c', fir: '#205448',
    },
    dark: {
      bg: '#171d20', surface: '#232e33', surfaceSoft: '#29383a',
      ink: '#ebf3f3', muted: '#b6c9c9', faint: '#a1b7b6', line: '#3d4c50', lineStrong: '#728984',
      sidebar: '#0d1518', sidebarInk: '#f0fbf8', sidebarMuted: '#b6cac8',
      picked: '#213f3b', pickedInk: '#eafdf7', mark: '#ffad78',
      accent: '#98dfc5', onAccent: '#102f29', accentInk: '#8fdcbe',
      sky: '#203d38', skyInk: '#edfaf3', skyMuted: '#b8d5cd',
      sun: '#f6b983', bird: '#9cccc0', ridge: '#31554e', slope: '#39695f',
      hill: '#40816e', water: '#628f80', pine: '#2d6357', fir: '#143b33',
    },
  },
  {
    id: 'indigo', name: '靛蓝与琥珀',
    light: {
      bg: '#f7f9fd', surface: '#ffffff', surfaceSoft: '#eaf0fa',
      ink: '#202b40', muted: '#50607a', faint: '#5a6a83', line: '#d7dfea', lineStrong: '#7c8ea9',
      sidebar: '#e8eef8', sidebarInk: '#1c3155', sidebarMuted: '#445a78',
      picked: '#ceddf4', pickedInk: '#163c76', mark: '#994919',
      accent: '#3155a4', onAccent: '#ffffff', accentInk: '#274f9d',
      sky: '#dfeaf9', skyInk: '#1c3560', skyMuted: '#475e80',
      sun: '#f2ae49', bird: '#385e8b', ridge: '#bcd2ed', slope: '#8fafd9',
      hill: '#7293bd', water: '#dce7f1', pine: '#466d9c', fir: '#283f6c',
    },
    dark: {
      bg: '#161c29', surface: '#222d41', surfaceSoft: '#263550',
      ink: '#eaf0fc', muted: '#b7c6df', faint: '#a4b6d4', line: '#394960', lineStrong: '#7185a9',
      sidebar: '#0c1220', sidebarInk: '#f3f6ff', sidebarMuted: '#b2c3dc',
      picked: '#293e60', pickedInk: '#eef5ff', mark: '#f7bc68',
      accent: '#a7c7ff', onAccent: '#112b50', accentInk: '#a4c6ff',
      sky: '#233858', skyInk: '#f2f6ff', skyMuted: '#b8cdea',
      sun: '#f2bf70', bird: '#adcbf4', ridge: '#314d74', slope: '#3d628c',
      hill: '#4b78a4', water: '#758fae', pine: '#2d4c79', fir: '#152e52',
    },
  },
  {
    id: 'walnut', name: '胡桃棕与米白',
    light: {
      bg: '#fcf8ef', surface: '#fffdf8', surfaceSoft: '#f5ecdc',
      ink: '#342b24', muted: '#6b5a4b', faint: '#766352', line: '#e3d8c8', lineStrong: '#a18b74',
      sidebar: '#efe5d4', sidebarInk: '#443226', sidebarMuted: '#695341',
      picked: '#dfcdb2', pickedInk: '#5e341b', mark: '#a64b23',
      accent: '#884421', onAccent: '#ffffff', accentInk: '#84401d',
      sky: '#f5e6cd', skyInk: '#502f20', skyMuted: '#73523a',
      sun: '#e49450', bird: '#815f43', ridge: '#e2c6a1', slope: '#d3ae86',
      hill: '#b69c71', water: '#f8e0b7', pine: '#7a7952', fir: '#50513a',
    },
    dark: {
      bg: '#211e1b', surface: '#322d28', surfaceSoft: '#3c332c',
      ink: '#f6eee0', muted: '#d4c1aa', faint: '#c1af98', line: '#50443b', lineStrong: '#92816f',
      sidebar: '#151312', sidebarInk: '#f8ead6', sidebarMuted: '#d4c4af',
      picked: '#4a372a', pickedInk: '#fff2de', mark: '#f2b372',
      accent: '#f4bd8d', onAccent: '#422711', accentInk: '#f3be93',
      sky: '#423123', skyInk: '#fcf0de', skyMuted: '#e3c6a8',
      sun: '#f2b966', bird: '#cba484', ridge: '#59402d', slope: '#765541',
      hill: '#896946', water: '#b38b63', pine: '#514f33', fir: '#272c22',
    },
  },
  {
    id: 'plum', name: '暮紫与珊瑚',
    light: {
      bg: '#f9f8fb', surface: '#ffffff', surfaceSoft: '#f2edf5',
      ink: '#332c3c', muted: '#675973', faint: '#70647c', line: '#e2dbe9', lineStrong: '#9989a5',
      sidebar: '#362d47', sidebarInk: '#fdf9ff', sidebarMuted: '#d7cce4',
      picked: '#57446b', pickedInk: '#fff5fb', mark: '#ffaa95',
      accent: '#704c82', onAccent: '#ffffff', accentInk: '#714284',
      sky: '#efe5f2', skyInk: '#432e51', skyMuted: '#695571',
      sun: '#f58d7e', bird: '#674b72', ridge: '#ddc9df', slope: '#c3a9cd',
      hill: '#a489b9', water: '#f1d9dc', pine: '#755d90', fir: '#4c3968',
    },
    dark: {
      bg: '#201d28', surface: '#332e40', surfaceSoft: '#3b3248',
      ink: '#f5effa', muted: '#cfc2de', faint: '#b9adcb', line: '#50465d', lineStrong: '#8c7c9e',
      sidebar: '#15131d', sidebarInk: '#f9f3ff', sidebarMuted: '#d1c3de',
      picked: '#47395b', pickedInk: '#fbf1ff', mark: '#ffa995',
      accent: '#dbbaf1', onAccent: '#382044', accentInk: '#dfbaf7',
      sky: '#40314e', skyInk: '#fef4ff', skyMuted: '#e2cbe7',
      sun: '#ffaa94', bird: '#dcb3d4', ridge: '#624672', slope: '#785782',
      hill: '#926a97', water: '#b38494', pine: '#5c3d68', fir: '#30253f',
    },
  },
]

export const defaultAppearance = { theme: 'grove', mode: 'system' }
export const modes = { system: '跟随系统', light: '浅色', dark: '深色' }

// 只返回内置标识。磁盘或请求里的其他字段不能流入 HTML、CSS 或界面配置。
export function parseAppearance(value) {
  const theme = themes.find(item => item.id === value?.theme)
  const mode = value?.mode
  if (!theme || typeof mode !== 'string' || !Object.hasOwn(modes, mode)) return null
  return { theme: theme.id, mode }
}

const statusColors = {
  light: {
    success: '#216747', successSoft: '#e3f1e9', amber: '#88520b', amberSoft: '#faf0d9',
    red: '#a12c24', redSoft: '#fae8e4', timestamp: '#99421c', backdrop: 'rgb(16 20 22 / 44%)',
  },
  dark: {
    success: '#a1dbbe', successSoft: '#203d31', amber: '#f6ca83', amberSoft: '#48391f',
    red: '#ffada1', redSoft: '#482822', timestamp: '#ffb288', backdrop: 'rgb(9 11 16 / 66%)',
  },
}

export function woodlandUrl(id, mode) {
  return '/woodland.svg?theme=' + id + '&mode=' + mode
}

function variables(values) {
  return Object.entries(values).map(([name, value]) =>
    '--' + name.replace(/[A-Z]/g, c => '-' + c.toLowerCase()) + ':' + value
  ).join(';')
}

export function appearanceCss(choice) {
  const { theme, mode } = parseAppearance(choice) || defaultAppearance
  const palette = themes.find(item => item.id === theme)
  function rules(scheme) {
    const colors = palette[scheme]
    const paleNav = scheme === 'light' && ['grove', 'indigo', 'walnut'].includes(theme)
    const vars = variables({
      ...colors, ...statusColors[scheme],
      sidebarOnline: paleNav ? '#216747' : '#93d5ae',
      sidebarOffline: paleNav ? '#a12c24' : '#ffada1',
      live: scheme === 'dark' ? colors.surfaceSoft : paleNav ? colors.skyInk : colors.sidebar,
      woodland: 'url("' + woodlandUrl(theme, scheme) + '")',
    })
    return ':root{color-scheme:' + scheme + ';' + vars + '}'
  }
  if (mode !== 'system') return rules(mode)
  return rules('light') + '@media (prefers-color-scheme: dark){' + rules('dark') + '}'
}

export function menuAppearance(choice) {
  const { theme, mode } = parseAppearance(choice) || defaultAppearance
  const palette = themes.find(item => item.id === theme)
  function panel({ bg, surfaceSoft, ink, muted, line, accent, onAccent }) {
    return { bg, surfaceSoft, ink, muted, line, accent, onAccent }
  }
  return { theme, mode, light: panel(palette.light), dark: panel(palette.dark) }
}

// 外链 SVG 无法继承网页的变量。只注入插画用色，保留原文件单独打开时的默认值。
export function colorWoodland(svg, params) {
  const choice = parseAppearance(params)
  if (!choice || choice.mode === 'system') return svg
  const { sun, bird, ridge, slope, hill, water, pine, fir } = themes.find(t => t.id === choice.theme)[choice.mode]
  return svg.replace('<svg ', '<svg style="' + variables({ sun, bird, ridge, slope, hill, water, pine, fir }) + '" ')
}
