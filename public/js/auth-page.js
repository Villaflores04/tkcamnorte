import { apiJson, setToken, setUser, getToken, refreshSession, setFormError, hydrateIcons, icon, mountThemeToggle } from './common.js';
import { stageArtwork, initParallax } from './motion.js';
const register = document.body.dataset.auth === 'register';
mountThemeToggle(document.getElementById('authThemeHost'));
document.getElementById('authArtwork').innerHTML = stageArtwork();
hydrateIcons(document);
initParallax(document);
document.querySelectorAll('[data-password]').forEach(button => {
  button.onclick = () => {
    const input = document.getElementById(button.dataset.password);
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    button.innerHTML = icon(show ? 'eyeOff' : 'eye');
    button.setAttribute('aria-label', `${show ? 'Hide' : 'Show'} ${input.id === 'confirmPassword' ? 'confirm password' : 'password'}`);
  };
});
// Caps Lock warning under every password field.
document.querySelectorAll('[data-password]').forEach(button => {
  const input = document.getElementById(button.dataset.password), wrap = input.closest('.field');
  const warn = document.createElement('small');
  warn.className = 'caps-warn'; warn.hidden = true; warn.textContent = 'Caps Lock is on';
  wrap.appendChild(warn);
  const check = e => { warn.hidden = !(e.getModifierState && e.getModifierState('CapsLock')); };
  input.addEventListener('keydown', check); input.addEventListener('keyup', check); input.addEventListener('blur', () => { warn.hidden = true; });
});
// Registration: password strength and match feedback (the server still enforces the rules).
if (register) {
  const pw = document.getElementById('password'), confirm = document.getElementById('confirmPassword');
  const meter = document.getElementById('pwMeter'), meterText = document.getElementById('pwMeterText'), matchHint = document.getElementById('matchHint');
  const labels = ['Use at least 8 characters.', 'Weak: add more characters.', 'Okay: add numbers or capitals.', 'Good', 'Strong'];
  const updateMeter = () => {
    const v = pw.value;
    let level = 0;
    if (v.length >= 8) level = 1 + (v.length >= 12) + (/[a-z]/.test(v) && /[A-Z]/.test(v)) + (/\d/.test(v) || /[^A-Za-z0-9]/.test(v));
    level = Math.min(level, 4);
    meter.dataset.level = String(v ? Math.max(level, 1) : 0);
    meterText.textContent = v ? (v.length < 8 ? 'Too short: 8 characters minimum.' : labels[level]) : labels[0];
  };
  const updateMatch = () => {
    if (!confirm.value) { matchHint.textContent = ''; matchHint.className = 'match-hint'; return; }
    const ok = confirm.value === pw.value;
    matchHint.textContent = ok ? '✓ Passwords match' : 'Passwords do not match yet';
    matchHint.className = 'match-hint ' + (ok ? 'ok' : 'warn');
  };
  pw.addEventListener('input', () => { updateMeter(); updateMatch(); }); confirm.addEventListener('input', updateMatch);
}
let submitting = false;
document.getElementById('authForm').onsubmit = async e => {
  e.preventDefault();
  if (submitting) return;
  setFormError('formError', '');
  const username = document.getElementById('username').value.trim();
  const password = document.getElementById(register ? 'password' : 'loginPassword').value;
  if (register && password !== document.getElementById('confirmPassword').value) return setFormError('formError', 'Your passwords do not match.');
  if (register && !/^[a-zA-Z0-9._]{3,24}$/.test(username)) return setFormError('formError', 'Use 3–24 letters, numbers, dots or underscores for your username.');
  submitting = true;
  const button = document.getElementById('submitBtn');
  const label = button.querySelector('.label');
  button.disabled = true;button.setAttribute('aria-busy', 'true');
  label.textContent = register ? 'Creating your account…' : 'Signing you in…';
  const body = { username, password };
  if (register) Object.assign(body, { fullName: document.getElementById('fullName').value.trim(), inviteCode: document.getElementById('inviteCode').value });
  try {
    const result = await apiJson(register ? '/auth/register' : '/auth/login', { method: 'POST', body: JSON.stringify(body) });
    if (!result.ok) { setFormError('formError', result.error || 'Please try again.'); return; }
    setToken(result.data.token);setUser(result.data.user);location.href = '/';
  } finally {
    submitting = false;button.disabled = false;button.removeAttribute('aria-busy');
    label.textContent = register ? 'Create account' : 'Sign in';
  }
};
// Bind the form first so a slow session check cannot delay typing or submission.
if (!register && getToken()) refreshSession().then(user => { if (user) location.href = '/'; });
