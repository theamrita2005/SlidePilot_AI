import { interpretPresentationCommand } from './command-nlp.js';

const welcome = document.querySelector('#welcomeScreen');
const dashboard = document.querySelector('#dashboardScreen');
const fileInput = document.querySelector('#fileInput');
const dropZone = document.querySelector('#dropZone');
const selectedFile = document.querySelector('#selectedFile');
const startButton = document.querySelector('#startPresent');
const toast = document.querySelector('#toast');
let activeFile = null;
let presenterWindow = null;
let toastTimer;
let voiceEnabled = false;
let voiceErrorMessage = '';
let presentationPaused = false;
let lastVoiceAction = null;
let lastVoiceCommandLabel = '';
let speechRecognition = null;
let voiceRestartTimer = null;
let voiceRestartAttempts = 0;
let pendingInterimCommand = null;
let interimCommandTimer = null;
let interimCommandCandidate = null;
let presentationDatabasePromise;
let accountSetupMode = false;

function getPresentationDatabase() {
  if (!('indexedDB' in window)) return Promise.reject(new Error('Local file storage is unavailable.'));
  if (!presentationDatabasePromise) {
    presentationDatabasePromise = new Promise((resolve, reject) => {
      const request = indexedDB.open('slidepilot-presentations', 1);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains('files')) database.createObjectStore('files', { keyPath: 'name' });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('Could not open local presentation storage.'));
    });
  }
  return presentationDatabasePromise;
}

async function savePresentationFile(file) {
  const database = await getPresentationDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction('files', 'readwrite');
    transaction.objectStore('files').put({
      name: file.name,
      blob: file,
      type: file.type,
      lastModified: file.lastModified
    });
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error || new Error('Could not save this presentation locally.'));
    transaction.onabort = () => reject(transaction.error || new Error('Saving this presentation was interrupted.'));
  });
}

async function loadPresentationFile(name) {
  const database = await getPresentationDatabase();
  return new Promise((resolve, reject) => {
    const request = database.transaction('files', 'readonly').objectStore('files').get(name);
    request.onsuccess = () => {
      const saved = request.result;
      resolve(saved?.blob ? new File([saved.blob], saved.name, { type: saved.type || '', lastModified: saved.lastModified || Date.now() }) : null);
    };
    request.onerror = () => reject(request.error || new Error('Could not read this saved presentation.'));
  });
}

function showDashboard() {
  welcome.classList.add('hidden');
  dashboard.classList.remove('hidden');
  window.scrollTo(0, 0);
}
function setTheme(theme) {
  const light = theme === 'light';
  document.body.classList.toggle('light', light);
  localStorage.setItem('slidepilot-theme', light ? 'light' : 'dark');
  document.querySelector('#setLightTheme')?.setAttribute('aria-pressed', String(light));
  document.querySelector('#setDarkTheme')?.setAttribute('aria-pressed', String(!light));
}
function toggleTheme() {
  setTheme(document.body.classList.contains('light') ? 'dark' : 'light');
}
function announce(message) {
  toast.textContent = message;
  toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.add('hidden'), 3200);
}
function humanSize(bytes) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
function bytesToHex(bytes) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}
function hexToBytes(hex) {
  return new Uint8Array(hex.match(/.{2}/g).map(byte => Number.parseInt(byte, 16)));
}
async function hashLocalPassword(password, saltHex) {
  if (!crypto.subtle) throw new Error('Secure sign-in is available when SlidePilot is opened through localhost or a secure connection.');
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const result = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: hexToBytes(saltHex), iterations: 120000, hash: 'SHA-256' }, key, 256);
  return bytesToHex(new Uint8Array(result));
}
function setAccountSetupMode(setup) {
  accountSetupMode = setup;
  document.querySelector('#loginTitle').textContent = setup ? 'Create a local account' : 'Log in';
  document.querySelector('#loginSubmit').innerHTML = setup ? 'Create account <span>→</span>' : 'Log in <span>→</span>';
  document.querySelector('#loginModeToggle').textContent = setup ? 'Already have an account? Log in' : 'Sign up with email';
  document.querySelector('#loginNameField').classList.toggle('hidden', !setup);
  document.querySelector('#loginName').required = setup;
  document.querySelector('#loginPassword').autocomplete = setup ? 'new-password' : 'current-password';
  document.querySelector('#loginStatus').textContent = '';
}
function updateLocalProfile(name, email) {
  const displayName = name || email.split('@')[0];
  document.querySelectorAll('.profile-copy strong, #profilePanel .profile-detail strong').forEach(element => { element.textContent = displayName; });
  document.querySelector('#profilePanel .profile-detail small').textContent = email;
}
async function submitLocalAccount(event) {
  event.preventDefault();
  const email = document.querySelector('#loginEmail').value.trim().toLowerCase();
  const password = document.querySelector('#loginPassword').value;
  const status = document.querySelector('#loginStatus');
  status.textContent = 'Checking this computer…';
  try {
    const existing = JSON.parse(localStorage.getItem('slidepilot-local-account') || 'null');
    if (accountSetupMode) {
      if (existing) {
        status.textContent = 'A local account already exists here. Log in with that account.';
        return;
      }
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const saltHex = bytesToHex(salt);
      const passwordHash = await hashLocalPassword(password, saltHex);
      const name = document.querySelector('#loginName').value.trim();
      localStorage.setItem('slidepilot-local-account', JSON.stringify({ name, email, salt: saltHex, passwordHash }));
      updateLocalProfile(name, email);
    } else {
      if (!existing) {
        status.textContent = 'No local account yet. Choose “Create a local account” first.';
        return;
      }
      const passwordHash = await hashLocalPassword(password, existing.salt);
      if (email !== existing.email || passwordHash !== existing.passwordHash) {
        status.textContent = 'Email or password does not match the account on this computer.';
        return;
      }
      updateLocalProfile(existing.name, existing.email);
    }
    document.querySelector('#loginPassword').value = '';
    document.querySelector('#loginPanel').classList.add('hidden');
    showDashboard();
  } catch (error) {
    status.textContent = error?.message || 'Could not complete local sign-in.';
  }
}
function selectFile(file) {
  if (!file) return;
  const ext = file.name.split('.').pop().toLowerCase();
  if (!['pptx', 'pdf'].includes(ext)) {
    announce('Please choose a PowerPoint (.pptx) or PDF file.');
    return;
  }
  activeFile = file;
  document.querySelector('#fileName').textContent = file.name;
  document.querySelector('#fileSize').textContent = humanSize(file.size);
  document.querySelector('#fileBadge').textContent = ext.toUpperCase();
  selectedFile.classList.remove('hidden');
  dropZone.classList.add('hidden');
  startButton.disabled = false;
  saveRecent(file);
  savePresentationFile(file).catch(() => announce('Selected for now, but this file could not be saved for next time.'));
}
function saveRecent(file) {
  const recent = JSON.parse(localStorage.getItem('slidepilot-recent') || '[]');
  const updated = [{ name: file.name, type: file.name.split('.').pop().toUpperCase(), size: humanSize(file.size), opened: new Date().toISOString() }, ...recent.filter(item => item.name !== file.name)].slice(0, 6);
  localStorage.setItem('slidepilot-recent', JSON.stringify(updated));
  renderRecent();
}
function renderRecent() {
  const list = document.querySelector('#recentList');
  const recent = JSON.parse(localStorage.getItem('slidepilot-recent') || '[]');
  document.querySelector('#recentCount').textContent = recent.length;
  document.querySelector('#emptyState').classList.toggle('hidden', recent.length > 0);
  list.innerHTML = recent.map(item => `<div class="recent-row"><span class="recent-thumb">${escapeText(item.type)}</span><div class="recent-name"><strong>${escapeText(item.name)}</strong><small>${escapeText(item.type)} · ${escapeText(item.size)}</small></div><button class="open-file" data-name="${escapeText(item.name)}">Select</button></div>`).join('');
  list.querySelectorAll('.open-file').forEach(button => button.addEventListener('click', () => openRecentPresentation(button.dataset.name)));
}
async function openRecentPresentation(name) {
  try {
    const file = await loadPresentationFile(name);
    if (!file) {
      announce('Import this presentation once from this browser, then it will be available in Recent presentations.');
      return;
    }
    selectFile(file);
    announce(`Selected “${name}”. Click Start presenting when ready.`);
  } catch {
    announce('Could not open this saved presentation. Please import the file again.');
  }
}
function escapeText(value) {
  return String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}

document.querySelector('#enterDashboard').addEventListener('click', showDashboard);
document.querySelector('#welcomeTheme').addEventListener('click', toggleTheme);
document.querySelector('#showLogin').addEventListener('click', () => {
  const account = JSON.parse(localStorage.getItem('slidepilot-local-account') || 'null');
  setAccountSetupMode(false);
  if (account) document.querySelector('#loginEmail').value = account.email;
  document.querySelector('#loginPanel').classList.remove('hidden');
  document.querySelector('#loginEmail').focus();
});
document.querySelector('#googleSignIn').addEventListener('click', () => {
  const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID?.trim();
  document.querySelector('#loginStatus').textContent = clientId
    ? 'Google sign-in still needs server-side token verification before it can be enabled.'
    : 'Google sign-in needs this app’s Google OAuth client ID. Email sign-up is ready below.';
});
document.querySelector('#closeLogin').addEventListener('click', () => document.querySelector('#loginPanel').classList.add('hidden'));
document.querySelector('#loginPanel').addEventListener('click', event => {
  if (event.target.id === 'loginPanel') event.currentTarget.classList.add('hidden');
});
window.addEventListener('keydown', event => {
  if (event.key === 'Escape') document.querySelector('#loginPanel').classList.add('hidden');
});
document.querySelector('#loginModeToggle').addEventListener('click', () => setAccountSetupMode(!accountSetupMode));
document.querySelector('#loginForm').addEventListener('submit', submitLocalAccount);
document.querySelector('#setLightTheme').addEventListener('click', () => setTheme('light'));
document.querySelector('#setDarkTheme').addEventListener('click', () => setTheme('dark'));
document.querySelector('#backHome').addEventListener('click', () => {
  dashboard.classList.add('hidden'); welcome.classList.remove('hidden'); window.scrollTo(0, 0);
});
function openPage(pageId) {
  const page = document.getElementById(pageId);
  if (!page) return;
  document.querySelector('#pageContent').classList.toggle('dashboard-expanded', pageId === 'dashboardPage');
  document.querySelectorAll('.page-view').forEach(view => view.classList.toggle('active', view === page));
  document.querySelectorAll('.nav-item[data-page]').forEach(item => item.classList.toggle('active', item.dataset.page === pageId));
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
document.querySelectorAll('[data-page]').forEach(button => button.addEventListener('click', () => openPage(button.dataset.page)));
document.querySelectorAll('[data-scroll]').forEach(button => button.addEventListener('click', () => {
  const target = document.getElementById(button.dataset.scroll);
  target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}));
function filterHelpArticles(query) {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  let visibleCount = 0;
  document.querySelectorAll('.help-faq').forEach(article => {
    const category = article.closest('.help-category');
    const searchableText = `${article.textContent} ${category.querySelector('h3').textContent}`.toLowerCase();
    const visible = terms.every(term => searchableText.includes(term));
    article.classList.toggle('hidden', !visible);
    if (visible) visibleCount += 1;
  });
  document.querySelectorAll('.help-category').forEach(category => {
    category.classList.toggle('hidden', !category.querySelector('.help-faq:not(.hidden)'));
  });
  document.querySelector('#helpNoResults').classList.toggle('hidden', visibleCount > 0);
}
document.querySelector('#helpSearchInput').addEventListener('input', event => {
  document.querySelectorAll('.help-topic-chip').forEach(chip => chip.classList.remove('selected'));
  filterHelpArticles(event.target.value);
});
document.querySelectorAll('.help-topic-chip').forEach(chip => chip.addEventListener('click', () => {
  const input = document.querySelector('#helpSearchInput');
  input.value = chip.dataset.helpQuery;
  document.querySelectorAll('.help-topic-chip').forEach(item => item.classList.toggle('selected', item === chip));
  filterHelpArticles(input.value);
}));
document.querySelectorAll('[data-theme-choice]').forEach(button => button.addEventListener('click', () => setTheme(button.dataset.themeChoice)));
document.querySelector('#presentationSearch').addEventListener('input', event => {
  const query = event.target.value.trim().toLowerCase();
  document.querySelectorAll('.recent-row').forEach(row => {
    row.classList.toggle('hidden', !row.textContent.toLowerCase().includes(query));
  });
});
fileInput.addEventListener('change', event => selectFile(event.target.files[0]));
for (const eventName of ['dragenter', 'dragover']) dropZone.addEventListener(eventName, event => { event.preventDefault(); dropZone.classList.add('dragover'); });
for (const eventName of ['dragleave', 'drop']) dropZone.addEventListener(eventName, event => { event.preventDefault(); dropZone.classList.remove('dragover'); });
dropZone.addEventListener('drop', event => selectFile(event.dataTransfer.files[0]));
document.querySelector('#removeFile').addEventListener('click', () => {
  activeFile = null; fileInput.value = ''; selectedFile.classList.add('hidden'); dropZone.classList.remove('hidden'); startButton.disabled = true;
});
startButton.addEventListener('click', async () => {
  if (!activeFile) return;
  presenterWindow = window.open('present.html', 'slidepilot-presenter', 'popup=yes,width=1200,height=800');
  if (!presenterWindow) {
    announce('Allow pop-ups for this page to open the presentation display.');
    return;
  }
  document.querySelector('#presenterConsole').classList.remove('hidden');
  document.body.classList.add('is-presenting');
  enableVoice();
  document.querySelector('#consoleFileName').textContent = activeFile.name;
  document.querySelector('#consoleFileType').textContent = activeFile.name.split('.').pop().toUpperCase();
  document.querySelector('#screenTip').textContent = 'Choose the projector screen, then use Full screen in that window.';
  document.querySelector('#speakerNotes').textContent = 'Loading presentation notes…';
  document.querySelector('#presenterConsole').scrollIntoView({ behavior: 'smooth', block: 'center' });
  if ('getScreenDetails' in window) {
    try {
      const details = await window.getScreenDetails();
      const externalScreen = details.screens.find(screen => !screen.isPrimary);
      if (externalScreen && presenterWindow && !presenterWindow.closed) {
        presenterWindow.moveTo(externalScreen.availLeft, externalScreen.availTop);
        presenterWindow.resizeTo(externalScreen.availWidth, externalScreen.availHeight);
        document.querySelector('#screenTip').textContent = 'Presentation window moved to the projector screen.';
      } else {
        document.querySelector('#screenTip').textContent = 'Only one screen detected. Connect the projector, then reopen presentation.';
      }
    } catch {
      document.querySelector('#screenTip').textContent = 'Move the presentation window to the projector, then use Full screen there.';
    }
  }
});
window.addEventListener('message', async event => {
  if (event.source !== presenterWindow) return;
  if (event.data?.type === 'SLIDEPILOT_READY' && activeFile) {
    const bytes = await activeFile.arrayBuffer();
    if (presenterWindow && !presenterWindow.closed) presenterWindow.postMessage({ type: 'SLIDEPILOT_FILE', name: activeFile.name, bytes }, '*', [bytes]);
  }
  if (event.data?.type === 'SLIDEPILOT_STATE') updatePresenterConsole(event.data);
  if (event.data?.type === 'SLIDEPILOT_PAUSED') presentationPaused = event.data.paused;
  if (event.data?.type === 'SLIDEPILOT_FIND_RESULT') {
    const message = event.data.found
      ? `Found “${event.data.query}” on slide ${event.data.current}.`
      : `I couldn’t find a slide matching “${event.data.query}.”`;
    setVoiceStatus(message, voiceEnabled);
  }
});
function updatePresenterConsole(state) {
  if (!state.total) return;
  document.querySelector('#currentSlideTitle').textContent = state.title || `Slide ${state.current}`;
  document.querySelector('#consolePageCount').textContent = `Slide ${state.current} of ${state.total}`;
  document.querySelector('#slideProgress').style.width = `${state.current / state.total * 100}%`;
  document.querySelector('#speakerNotes').textContent = state.notes || 'No notes on this slide.';
  document.querySelector('#screenTip').textContent = 'Use these controls from your computer. Slides show on the projector.';
  document.querySelector('#consolePrevious').disabled = state.current <= 1;
  document.querySelector('#consoleNext').disabled = state.current >= state.total;
}
document.querySelector('#consolePrevious').addEventListener('click', () => presenterWindow?.postMessage({ type: 'SLIDEPILOT_NAV', delta: -1 }, '*'));
document.querySelector('#consoleNext').addEventListener('click', () => presenterWindow?.postMessage({ type: 'SLIDEPILOT_NAV', delta: 1 }, '*'));
document.querySelector('#consoleZoomIn').addEventListener('click', () => presenterWindow?.postMessage({ type: 'SLIDEPILOT_ZOOM', value: 1.25 }, '*'));
document.querySelector('#consoleZoomOut').addEventListener('click', () => presenterWindow?.postMessage({ type: 'SLIDEPILOT_ZOOM', value: 0.8 }, '*'));
document.querySelector('#consoleZoomReset').addEventListener('click', () => presenterWindow?.postMessage({ type: 'SLIDEPILOT_ZOOM_RESET' }, '*'));
for (const [id, x, y] of [['panLeft', -1, 0], ['panRight', 1, 0], ['panUp', 0, -1], ['panDown', 0, 1]]) {
  document.querySelector(`#${id}`).addEventListener('click', () => presenterWindow?.postMessage({ type: 'SLIDEPILOT_PAN', x, y }, '*'));
}
document.querySelector('#endPresent').addEventListener('click', () => {
  stopVoice();
  presenterWindow?.close(); presenterWindow = null;
  presentationPaused = false;
  document.body.classList.remove('is-presenting');
  document.querySelector('#presenterConsole').classList.add('hidden');
});
function setVoiceStatus(message, listening = false) {
  document.querySelector('#voiceStatus').textContent = message;
  document.querySelector('#voiceStatusMark').classList.toggle('hidden', !/(error|blocked|does not support|internet connection|could not|aborted)/i.test(message));
  const button = document.querySelector('#voiceButton');
  button.classList.toggle('listening', listening);
  document.querySelector('#voiceButtonLabel').textContent = listening ? 'Stop voice controls' : 'Start voice controls';
}
function stopVoice() {
  voiceEnabled = false;
  voiceErrorMessage = '';
  voiceRestartAttempts = 0;
  clearTimeout(voiceRestartTimer);
  clearTimeout(interimCommandTimer);
  interimCommandCandidate = null;
  pendingInterimCommand = null;
  speechRecognition?.abort();
  speechRecognition = null;
  setVoiceStatus('Voice controls are off.');
}
function handleVoiceTranscript(transcript, { interim = false } = {}) {
  const interpreted = interpretPresentationCommand(transcript, { isPaused: presentationPaused });
  if (!interim && pendingInterimCommand) {
    const sameCommand = interpreted && JSON.stringify(interpreted.action) === pendingInterimCommand.key;
    const recentlyExecuted = Date.now() - pendingInterimCommand.at < 3000;
    pendingInterimCommand = null;
    if (sameCommand && recentlyExecuted) return;
  }
  if (!interim) {
    clearTimeout(interimCommandTimer);
    interimCommandCandidate = null;
  }
  if (!interpreted) {
    setVoiceStatus(`Heard “${transcript}” · try “next slide” or “open thank you page.”`, true);
    return;
  }
  if (interpreted.action.type === 'SLIDEPILOT_REPEAT_LAST') {
    if (lastVoiceAction) {
      presenterWindow?.postMessage(lastVoiceAction, '*');
      setVoiceStatus(`Heard “${transcript}” · repeating ${lastVoiceCommandLabel}.`, true);
    } else {
      setVoiceStatus(`Heard “${transcript}” · there is no earlier command to repeat.`, true);
    }
    return;
  }
  lastVoiceAction = structuredClone(interpreted.action);
  lastVoiceCommandLabel = interpreted.label;
  presenterWindow?.postMessage(interpreted.action, '*');
  setVoiceStatus(`Heard “${transcript}” · ${interpreted.label}.`, true);
}
function handleInterimVoiceCommand(transcript) {
  const phrase = transcript.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const interpreted = interpretPresentationCommand(phrase, { isPaused: presentationPaused });
  if (!interpreted || !isFastInterimCommand(phrase, interpreted)) return;
  const key = JSON.stringify(interpreted.action);
  if (pendingInterimCommand?.key === key && Date.now() - pendingInterimCommand.at < 3000) return;
  if (interimCommandCandidate?.key === key) return;
  clearTimeout(interimCommandTimer);
  interimCommandCandidate = { key, phrase };
  interimCommandTimer = setTimeout(() => {
    if (!voiceEnabled || interimCommandCandidate?.key !== key) return;
    pendingInterimCommand = { key, at: Date.now() };
    interimCommandCandidate = null;
    handleVoiceTranscript(phrase, { interim: true });
  }, 110);
}
function isFastInterimCommand(transcript, interpreted = null) {
  const phrase = transcript.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const command = interpreted || interpretPresentationCommand(phrase, { isPaused: presentationPaused });
  if (!command) return false;
  const fastPhrases = /^(next(?: slide)?|go next|go forward|move forward|forward|previous(?: slide)?|go to previous slide|go back|again|repeat(?: that| last command)?|back to normal|reset zoom|fit the slide|zoom in|zoom out|make it bigger|pause|resume|continue|show slides again|show the left side|show the right side|show the upper side|show the lower side)$/;
  const actionType = command.action.type;
  const structuredFast = ['SLIDEPILOT_NAV', 'SLIDEPILOT_HISTORY_BACK', 'SLIDEPILOT_REPEAT_LAST', 'SLIDEPILOT_ZOOM', 'SLIDEPILOT_ZOOM_RESET', 'SLIDEPILOT_PAN', 'SLIDEPILOT_PAUSE'].includes(actionType);
  const specificTarget = actionType === 'SLIDEPILOT_GOTO' && /^(?:go to|open|show|jump to|take me to)\s+(?:slide|page)\s+(?:\d+|[a-z]+(?:[- ](?:one|two|three|four|five|six|seven|eight|nine))?)$/.test(phrase);
  const namedSlide = actionType === 'SLIDEPILOT_FIND_SLIDE' && /(?:slide|page)$/.test(phrase);
  return fastPhrases.test(phrase) || structuredFast || specificTarget || namedSlide;
}
function scheduleVoiceRestart(recognition) {
  if (!voiceEnabled || speechRecognition !== recognition) return;
  clearTimeout(voiceRestartTimer);
  const delay = Math.min(4000, 350 * (2 ** voiceRestartAttempts));
  voiceRestartAttempts = Math.min(voiceRestartAttempts + 1, 4);
  setVoiceStatus('Voice connection interrupted · reconnecting…', true);
  voiceRestartTimer = setTimeout(() => {
    if (!voiceEnabled || speechRecognition !== recognition) return;
    try {
      recognition.start();
    } catch {
      scheduleVoiceRestart(recognition);
    }
  }, delay);
}
async function enableVoice() {
  if (voiceEnabled) { stopVoice(); return; }
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) {
    setVoiceStatus('This browser does not support voice recognition. Try Chrome or Edge.');
    return;
  }
  voiceEnabled = true;
  voiceErrorMessage = '';
  setVoiceStatus('Starting browser voice recognition. Internet access may be required.', true);
  try {
    const recognition = new Recognition();
    speechRecognition = recognition;
    recognition.lang = 'en-IN';
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 3;
    recognition.onstart = () => {
      voiceRestartAttempts = 0;
      setVoiceStatus('Listening · browser voice recognition is on.', true);
    };
    recognition.onresult = event => {
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const transcripts = Array.from({ length: result.length }, (_, index) => result[index]?.transcript?.trim()).filter(Boolean);
        if (result.isFinal) {
          const bestMatch = transcripts.find(transcript => interpretPresentationCommand(transcript, { isPaused: presentationPaused }));
          if (bestMatch) handleVoiceTranscript(bestMatch);
          else if (transcripts[0]) handleVoiceTranscript(transcripts[0]);
        } else {
          const fastMatch = transcripts.find(transcript => isFastInterimCommand(transcript));
          if (fastMatch) handleInterimVoiceCommand(fastMatch);
          else if (transcripts[0]) handleInterimVoiceCommand(transcripts[0]);
        }
      }
    };
    recognition.onerror = event => {
      if (event.error === 'no-speech') return;
      const fatalErrors = ['not-allowed', 'service-not-allowed', 'audio-capture', 'language-not-supported'];
      if (fatalErrors.includes(event.error)) {
        voiceErrorMessage = event.error === 'not-allowed' || event.error === 'service-not-allowed'
          ? 'Microphone access is blocked. Allow microphone access in your browser.'
          : event.error === 'audio-capture'
            ? 'No microphone was found. Connect or enable a microphone, then restart voice controls.'
            : 'This browser does not support voice recognition for the selected language.';
        voiceEnabled = false;
        clearTimeout(voiceRestartTimer);
        setVoiceStatus(voiceErrorMessage);
      } else if (event.error === 'network') {
        setVoiceStatus('Voice connection interrupted · reconnecting…', true);
      } else {
        setVoiceStatus(`Voice recognition warning: ${event.error}. Reconnecting…`, true);
      }
    };
    recognition.onend = () => {
      if (!voiceEnabled || speechRecognition !== recognition) return;
      scheduleVoiceRestart(recognition);
    };
    recognition.start();
  } catch (error) {
    voiceEnabled = false;
    voiceRestartAttempts = 0;
    speechRecognition = null;
    voiceErrorMessage = error.message || 'Could not start browser voice recognition.';
    setVoiceStatus(voiceErrorMessage);
  }
}
document.querySelector('#voiceButton').addEventListener('click', enableVoice);
setTheme(localStorage.getItem('slidepilot-theme') || 'light');
renderRecent();
