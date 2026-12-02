export function renderValue(element, text) {
  const match = /^(.*) (kg|kcal)$/.exec(text);
  element.classList.toggle('has-unit', Boolean(match));
  if (!match) {
    element.textContent = text;
    return;
  }
  const value = document.createElement('span');
  value.className = 'value-number';
  value.textContent = match[1];
  const unit = document.createElement('span');
  unit.className = 'value-unit';
  unit.textContent = match[2];
  element.replaceChildren(value, ' ', unit);
}

const theme = document.getElementById('app-theme');
const themeStatus = document.getElementById('theme-status');
const themeKey = 'DELTA:theme';
const systemDark = window.matchMedia('(prefers-color-scheme: dark)');

export function syncThemeColor() {
  const dark = theme.value === 'dark' || (theme.value === 'system' && systemDark.matches);
  document.querySelector('meta[name="theme-color"]').content = dark ? '#101010' : '#f3f3f5';
}

function applyTheme(value) {
  theme.value = ['light', 'dark'].includes(value) ? value : 'system';
  document.documentElement.dataset.theme = theme.value;
  if (document.documentElement.dataset.launch === 'ready') syncThemeColor();
}

try { applyTheme(localStorage.getItem(themeKey)); }
catch { applyTheme('system'); }

theme.addEventListener('change', () => {
  applyTheme(theme.value);
  try {
    localStorage.setItem(themeKey, theme.value);
    themeStatus.textContent = '';
  } catch {
    themeStatus.textContent = 'テーマ設定を保存できませんでした。';
  }
});

window.addEventListener('storage', (event) => {
  if (event.key === themeKey || event.key === null) applyTheme(event.newValue);
});

systemDark.addEventListener('change', () => {
  if (document.documentElement.dataset.launch === 'ready') syncThemeColor();
});
