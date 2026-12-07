const smallNumbers = {
  one: 1, first: 1, two: 2, second: 2, three: 3, third: 3, four: 4, fourth: 4,
  five: 5, fifth: 5, six: 6, sixth: 6, seven: 7, seventh: 7, eight: 8, eighth: 8,
  nine: 9, ninth: 9, ten: 10, tenth: 10, eleven: 11, eleventh: 11, twelve: 12, twelfth: 12,
  thirteen: 13, thirteenth: 13, fourteen: 14, fourteenth: 14, fifteen: 15, fifteenth: 15,
  sixteen: 16, sixteenth: 16, seventeen: 17, seventeenth: 17, eighteen: 18, eighteenth: 18,
  nineteen: 19, nineteenth: 19, twenty: 20, twentieth: 20,
};
const numberExpression = '(\\d+|twenty[- ](?:one|two|three|four|five|six|seven|eight|nine)|[a-z]+)';

function parseNumber(value) {
  const word = value.replace('-', ' ');
  const numeric = Number(word);
  if (Number.isInteger(numeric) && numeric > 0) return numeric;
  if (smallNumbers[word]) return smallNumbers[word];
  const compound = word.match(/^twenty (one|two|three|four|five|six|seven|eight|nine)$/);
  return compound ? 20 + smallNumbers[compound[1]] : null;
}

function includesAny(text, words) {
  return words.some(word => new RegExp(`\\b${word}\\b`).test(text));
}

function readSlideTarget(text) {
  const patterns = [
    new RegExp(`\\b(?:slide|page)\\s+(?:number\\s+)?${numberExpression}\\b`),
    new RegExp(`\\b(?:the )?${numberExpression}\\s+(?:slide|page|one)\\b`),
    new RegExp(`\\b(?:to|at|on|number)\\s+(?:the )?${numberExpression}(?:\\s+(?:slide|page|one))?\\b`),
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) {
      const value = [...match].slice(1).find(part => part && (parseNumber(part) || part === '0'));
      if (value) return parseNumber(value);
    }
  }
  return null;
}

/** Local intent parser for short presentation commands. */
export function interpretPresentationCommand(transcript, { isPaused = false } = {}) {
  const text = String(transcript).toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\b(?:please|could you|can you|would you|for me|thanks)\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return null;

  if (includesAny(text, ['resume', 'unpause', 'continue', 'carry on', 'keep going', 'bring back', 'show again']) && isPaused) {
    return { action: { type: 'SLIDEPILOT_PAUSE', paused: false }, label: 'Resume presentation' };
  }
  if (includesAny(text, ['pause', 'stop', 'black screen', 'blank screen', 'hide the slide', 'hold on', 'freeze the screen'])) {
    return { action: { type: 'SLIDEPILOT_PAUSE', paused: true }, label: 'Pause presentation' };
  }

  const imageIntent = includesAny(text, ['image', 'picture', 'photo', 'graphic', 'illustration', 'visual']);
  const zoomIntent = includesAny(text, ['zoom', 'magnify', 'magnification', 'enlarge', 'bigger', 'larger', 'closer', 'shrink', 'smaller']);
  const panIntent = includesAny(text, ['pan', 'move', 'shift', 'look', 'show', 'see', 'go', 'scroll', 'view']);
  if (panIntent && includesAny(text, ['left', 'right', 'upper', 'up', 'lower', 'down'])) {
    const x = includesAny(text, ['left']) ? -1 : includesAny(text, ['right']) ? 1 : 0;
    const y = includesAny(text, ['up', 'upper']) ? -1 : includesAny(text, ['down', 'lower']) ? 1 : 0;
    return { action: { type: 'SLIDEPILOT_PAN', x, y }, label: `Move view ${x < 0 ? 'left' : x > 0 ? 'right' : y < 0 ? 'up' : 'down'}` };
  }
  const slideTarget = readSlideTarget(text);
  const imagePageMatch = text.match(new RegExp(`\\b(?:on|at|from)\\s+(?:slide|page)\\s+${numberExpression}\\b`));
  if (imageIntent && zoomIntent) {
    const imagePage = imagePageMatch ? [...imagePageMatch].slice(1).find(part => parseNumber(part)) : null;
    const page = imagePage ? parseNumber(imagePage) : slideTarget;
    return { action: { type: 'SLIDEPILOT_FOCUS_IMAGE', page }, label: page ? `Focus image on page ${page}` : 'Focus image on this slide' };
  }

  const goToVerb = includesAny(text, ['go', 'take', 'jump', 'show', 'open', 'switch', 'move', 'display', 'bring', 'see', 'head', 'return', 'start']);
  const directionWords = includesAny(text, ['next', 'forward', 'advance', 'ahead', 'following', 'back', 'backward', 'previous', 'prior', 'earlier']);
  const hasSlideContext = includesAny(text, ['slide', 'page', 'presentation', 'deck']);
  if (includesAny(text, ['first', 'beginning', 'start over', 'from the start']) && hasSlideContext) {
    return { action: { type: 'SLIDEPILOT_GOTO', page: 1 }, label: 'Go to first slide' };
  }
  if (includesAny(text, ['last', 'final', 'end']) && hasSlideContext && !includesAny(text, ['where i was', 'where i left off', 'i visited', 'i was on'])) {
    return { action: { type: 'SLIDEPILOT_GOTO', page: 'last' }, label: 'Go to last slide' };
  }
  if (slideTarget && goToVerb && (!directionWords || /\bto\b.*\b(?:slide|page)\b/.test(text))) {
    return { action: { type: 'SLIDEPILOT_GOTO', page: slideTarget }, label: `Go to slide ${slideTarget}` };
  }

  const titleRequest = text.match(/\b(?:open|show|display|find|jump to|switch to|go to|take me to|bring up|navigate to)\s+(?:(?:me|the)\s+)?(.+?)\s+(?:slide|page)\b/);
  if (titleRequest?.[1]) {
    const query = titleRequest[1].replace(/\b(?:the|a|an|please)\b/g, '').trim();
    if (query && !parseNumber(query)) {
      return { action: { type: 'SLIDEPILOT_FIND_SLIDE', query }, label: `Find “${query}” slide` };
    }
  }

  if (includesAny(text, ['reset', 'restore', 'normal size', 'normal view', 'back to normal', 'return to normal', 'original size', 'original view', 'fit', 'default zoom', 'zoom reset'])) {
    return { action: { type: 'SLIDEPILOT_ZOOM_RESET' }, label: 'Reset zoom' };
  }
  if (zoomIntent && includesAny(text, ['out', 'back', 'smaller', 'away', 'reduce', 'decrease', 'shrink'])) {
    return { action: { type: 'SLIDEPILOT_ZOOM', value: 0.8 }, label: 'Zoom out' };
  }
  if (zoomIntent && includesAny(text, ['in', 'closer', 'bigger', 'larger', 'increase', 'up', 'more'])) {
    return { action: { type: 'SLIDEPILOT_ZOOM', value: 1.25 }, label: 'Zoom in' };
  }

  if (includesAny(text, ['again', 'repeat that', 'do that again', 'repeat last command'])) {
    return { action: { type: 'SLIDEPILOT_REPEAT_LAST' }, label: 'Repeat last command' };
  }
  if (includesAny(text, ['go back', 'back', 'where i was', 'where i left off', 'last page i was on', 'last slide i was on'])) {
    return { action: { type: 'SLIDEPILOT_HISTORY_BACK' }, label: 'Return to last visited slide' };
  }

  if (includesAny(text, ['next', 'forward', 'advance', 'ahead', 'following', 'move on', 'skip', 'another', 'continue'])) {
    return { action: { type: 'SLIDEPILOT_NAV', delta: 1 }, label: 'Next slide' };
  }
  if (includesAny(text, ['previous', 'prior', 'backward', 'earlier', 'preceding', 'last one'])) {
    return { action: { type: 'SLIDEPILOT_NAV', delta: -1 }, label: 'Previous slide' };
  }

  // Avoid treating ordinary remarks containing a number as a navigation command.
  if (slideTarget && goToVerb && !directionWords) {
    return { action: { type: 'SLIDEPILOT_GOTO', page: slideTarget }, label: `Go to slide ${slideTarget}` };
  }
  return null;
}
