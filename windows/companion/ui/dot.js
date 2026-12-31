'use strict';
const dot = document.getElementById('dot');
let at = { x: 0.5, y: 0.5 }, planned = false;
window.pop.on(p => { at = p; if (!planned) { planned = true; requestAnimationFrame(() => { planned = false; dot.style.transform = `translate(${at.x * innerWidth}px, ${at.y * innerHeight}px)`; }); } });
