// Both the storefront and the pre-launch gallery use the same two-sided print.
export function cardFaces(front = '', number = '') {
  return '<span class="card-shadow" aria-hidden="true"></span><span class="card-bob"><span class="card-tilt" aria-hidden="true">' +
    '<span class="card-print" data-card-face>' + front + '</span><span class="card-back"><span>Durov Figurine Puzzle</span>' +
    '<strong data-back-number>' + number + '</strong><small>@durovparts_app</small></span></span></span>';
}

// Keep the previous print visible until its successor has decoded. A stale load cannot replace a newer selection.
export async function showCardImage(face, n, img, animate) {
  face.dataset.request = String(n);
  try { await img.decode(); } catch { return false; }
  if (!face.isConnected || face.dataset.request !== String(n)) return false;
  const previous = face.lastElementChild;
  face.replaceChildren(...(previous ? [previous, img] : [img]));
  face.dataset.number = String(n);
  if (previous && animate && img.animate) {
    const effect = img.animate([{opacity:0}, {opacity:1}], {duration:460, easing:'ease-in-out'});
    effect.finished.then(() => previous.remove(), () => previous.remove());
  } else previous?.remove();
  return true;
}

export function attachCardRotation(stage, signal, onPointerChange) {
  const options = {signal};
  let pointer;
  let yaw = -12, pitch = 6, suppressClick = false;
  function rotate(y, p) {
    yaw = y; pitch = Math.max(-52, Math.min(52, p));
    stage.classList.toggle('back-facing', Math.cos(yaw * Math.PI / 180) < 0);
    stage.style.setProperty('--yaw', yaw + 'deg');
    stage.style.setProperty('--pitch', pitch + 'deg');
  }
  function faceForward() {
    if (!pointer) rotate(Math.round((yaw + 12) / 360) * 360 - 12, 6);
  }
  stage.addEventListener('pointerdown', e => {
    if (!e.isPrimary || e.button !== 0) return;
    suppressClick = false;
    pointer = {id:e.pointerId, x:e.clientX, y:e.clientY, yaw, pitch};
    onPointerChange();
  }, options);
  stage.addEventListener('pointermove', e => {
    const drag = pointer;
    if (!drag || drag.id !== e.pointerId) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.active) {
      if (Math.hypot(dx,dy) < 5) return;
      drag.active = true; suppressClick = true;
      stage.setPointerCapture(e.pointerId);
      stage.classList.add('rotating');
    }
    rotate(drag.yaw + dx * 360 / Math.max(180, stage.clientWidth), drag.pitch - dy * .42);
  }, options);
  function end(e) {
    if (pointer?.id !== e.pointerId) return;
    pointer = null;
    stage.classList.remove('rotating');
    onPointerChange();
  }
  for (const event of ['pointerup','pointercancel','lostpointercapture']) window.addEventListener(event, end, options);
  stage.addEventListener('click', e => {
    if (suppressClick && e.detail) { e.preventDefault(); e.stopPropagation(); }
    suppressClick = false;
  }, options);
  stage.addEventListener('keydown', e => {
    if (!['ArrowLeft','ArrowRight','ArrowDown','ArrowUp'].includes(e.key)) return;
    e.preventDefault();
    rotate(yaw + (e.key === 'ArrowRight' ? 30 : e.key === 'ArrowLeft' ? -30 : 0),
      pitch + (e.key === 'ArrowUp' ? 12 : e.key === 'ArrowDown' ? -12 : 0));
  }, options);
  return {faceForward, get held() { return Boolean(pointer); }};
}
