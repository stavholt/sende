// The user's pages in the Sende window. Runs after app.js and uses its pieces (icon, btn, box, modal, names, views, more).
{
  const draw1 = (...p) => p.map(d => ['path', { d }]);
  Object.assign(icons, Object.fromEntries(Object.entries({
    Bell: draw1('M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9', 'M10.3 21a1.94 1.94 0 0 0 3.4 0'), BellRing: draw1('M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9', 'M10.3 21a1.94 1.94 0 0 0 3.4 0', 'M4 2C2.8 3.7 2 5.7 2 8', 'M22 8c0-2.3-.8-4.3-2-6'),
    Message: draw1('M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'), Phone: draw1('M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z'),
    Shield: draw1('M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z', 'm9 12 2 2 4-4'),
    Camera: draw1('M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3z', 'M12 10a3 3 0 1 0 0 6 3 3 0 0 0 0-6'), Torch: draw1('M18 6H6', 'M18 2H6v5l3 4v11h6V11l3-4z', 'M12 14v2'), Mirror: draw1('M8 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h3', 'M16 3h3a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-3', 'M12 20v2', 'M12 14v2', 'M12 8v2', 'M12 2v2'), Rotate: draw1('M21 12a9 9 0 1 1-9-9c2.5 0 4.9 1 6.7 2.7L21 8', 'M21 3v5h-5'),
    Mic: draw1('M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z', 'M19 10v2a7 7 0 0 1-14 0v-2', 'M12 19v3'), Volume: draw1('M11 5 6 9H2v6h4l5 4z', 'M15.5 8.5a5 5 0 0 1 0 7', 'M19 5a10 10 0 0 1 0 14'), Record: [['circle', { cx: 12, cy: 12, r: 9 }], ['circle', { cx: 12, cy: 12, r: 3.5 }]],
    Scan: draw1('M3 7V5a2 2 0 0 1 2-2h2', 'M17 3h2a2 2 0 0 1 2 2v2', 'M21 17v2a2 2 0 0 1-2 2h-2', 'M7 21H5a2 2 0 0 1-2-2v-2', 'M7 8h10', 'M7 12h10', 'M7 16h6'), Work: draw1('M16 20V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16', 'M4 6h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z'),
    Plus: draw1('M5 12h14', 'M12 5v14'), Minus: draw1('M5 12h14'), Back: draw1('m12 19-7-7 7-7', 'M19 12H5'), Star: draw1('m12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.8-6.2-3.2L5.8 21 7 14.2 2 9.3l6.9-1z'), Picture: draw1('M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z', 'M9 7a2 2 0 1 0 0 4 2 2 0 0 0 0-4', 'm21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21'),
  }).map(([k, v]) => [k, ['svg', {}, v]])));

  let failed = '', apps = null, loadingApps = null, box = 'Messages', threads = null, open = null, lines = null, people = null, calls = null, find = '', dir = '/sdcard', list = null, picked = new Set(), appFind = '', sound = null;
  const N = () => S.companion, clean = m => m.replace(/^Error invoking.*?: (Error: )?/, '');
  /** Asks the main process. Without a phone, it explains how to connect one. */
  const P = (what, ...a) => sende.act('companion', what, ...a).catch(e => { const m = clean(e.message); m === 'setup' ? names.phoneSetup() : say(m); return undefined; });
  const flip = (a, is, title, sub) => `<div class="setting"><div class="col grow"><h3>${title}</h3><span class="sub">${sub}</span></div><button role="switch" aria-checked="${!!is}" aria-label="${title}" class="switch" data-act="${a}"></button></div>`;
  const pic = (pkg, w = 40) => { const a = apps?.find(x => x.pkg === pkg); return a?.icon ? `<img class="appIcon" alt="" width="${w}" height="${w}" src="data:image/png;base64,${a.icon}">` : `<span class="appIcon none" style="width:${w}px;height:${w}px">${icon('Smartphone', w / 2)}</span>`; };
  const ago = t => { const d = new Date(t); return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString([], { month: 'short', day: 'numeric' }); };
  const gb = n => n >= 1e9 ? (n / 1e9).toFixed(1) + ' GB' : Math.round(n / 1e6) + ' MB', last9 = n => String(n).replace(/\D/g, '').slice(-9);
  /** The first letter, also of an emoji, and of a contact without a name. */
  const initial = x => esc(([...String(x || '').trim()][0] || '?').toUpperCase());
  const nothing = (k, t) => `<div class="empty box">${icon(k, 30)}${t}</div>`;

  // ---------------------------------------------------------------- when something is missing first

  const lockScreen = () => `<div class="box gate"><span class="circ">${icon('LockKeyhole', 20)}</span><h2>Locked</h2><p class="sub">Type your Sende PIN to see your phone’s messages and files.${N().waitingNotes ? ` ${N().waitingNotes} notifications are waiting.` : ''}</p><input class="field code" id="unlockPin" data-keep type="password" inputmode="numeric" maxlength="8" autocomplete="off" aria-label="PIN">${btn('unlock', 'Unlock', '', 'primary')}${N().linked ? btn('unlockPhone', N().asking === 'unlock' ? 'Look at your phone…' : 'Unlock with the phone', 'Smartphone') : ''}</div>`;
  const halt = (k, title, text, buttons) => `<div class="box gate"><span class="circ">${icon(k, 20)}</span><h2>${title}</h2><p class="sub">${text}</p><div class="actions">${buttons}</div></div>`;
  const lookBtn = btn('lookAgain', 'Look again');
  /** Why a phone that Sende knows isn't connected. */
  function why() {
    const p = N(), t = p.trouble;
    if (p.paused) return halt('Shield', 'The connection is paused', 'Sende doesn’t connect to your phone until you continue.', btn('p:pause', 'Continue', '', 'primary'));
    if (t === 'restarted') return halt('Smartphone', 'One step for the screen, files and webcam', `${p.linked ? 'Messages, calls, notifications, voice and touchpad work already. ' : ''}Your phone closed its debugging, as it does when it restarts. Turn on <b>Wireless debugging</b> in the phone’s Developer options, and click Look again. If it won’t turn on, join the phone to any Wi-Fi for a moment; your hotspot can stay on.`, lookBtn);
    if (t === 'stopped') return halt('Shield', 'You stopped this laptop on the phone', 'To use it again, open Sende on the phone, tap My laptop, Security and Allow a laptop again. Then click Pair again.', btn('p:pairAgain', 'Pair again', '', 'primary'));
    if (t === 'taken') return halt('Shield', 'The phone is paired with another laptop', 'To use this one instead, open Sende on the phone, tap My laptop, Security and Pair a different laptop. Then click Pair again.', btn('p:pairAgain', 'Pair again', '', 'primary'));
    if (t === 'unpaired') return halt('Shield', 'Pair with the phone again', 'The app on the phone was installed again or its data was cleared, so it doesn’t know this laptop.', btn('p:pairAgain', 'Pair again', '', 'primary') + lookBtn);
    if (t === 'other') return halt('Shield', 'This isn’t your phone', 'Another device answers in its place, so Sende didn’t connect. If you have a new phone, set it up.', btn('phoneSetup', 'Set up') + lookBtn);
    if (p.setup) return p.installed && !p.outdated ? halt('Shield', 'Pairing with your phone', 'This takes a few seconds.', lookBtn)
      : halt('Shield', p.installed ? 'Update the app on your phone' : 'Put Sende on the phone', `One click, and nothing to do on the phone. ${p.installed ? 'After that' : 'It allows what it needs, and'} everything between the two is encrypted.`, btn('installApp', p.installing ? 'Installing…' : p.installed ? 'Update' : 'Install', '', 'primary'));
    if (p.used && !p.waiting && !p.safety.trusted) return halt('Wifi', 'Sende doesn’t know this Wi-Fi', p.safety.here ? `It looks for your phone only on networks you trust. Is your phone on “${esc(p.safety.here)}”?` : 'This computer isn’t on Wi-Fi.', p.safety.here ? btn('trustHere', 'Trust this Wi-Fi', '', 'primary') + lookBtn : lookBtn);
    return '';
  }
  const noPhone = () => why() || `<div class="box gate"><span class="circ">${icon('Smartphone', 20)}</span><h2>${N().waiting ? 'Tap Allow on the phone' : 'Your phone isn’t connected'}</h2><p class="sub">${N().waiting ? 'The phone asks whether this computer may be used. Tick “Always allow”.' : N().used ? 'Sende connects by itself on your hotspot. If the phone was restarted, turn on Wireless debugging in its Developer options and click Look again.' : 'Set it up once over your hotspot, without a cable. After that it connects by itself.'}</p><div class="actions">${btn('phoneSetup', 'Set up', '', 'primary')}${btn('lookAgain', 'Look again')}</div></div>`;
  const noApp = () => `<div class="box gate"><span class="circ">${icon('Download', 20)}</span><h2>${N().installed ? 'Connecting to Sende on the phone' : 'Put Sende on the phone'}</h2><p class="sub">${N().installed ? 'If this takes longer than a minute, install it again.' : 'Calls, messages, notifications and scanning need the app on the phone. Sende installs it and allows what it needs.'}</p>${btn('installApp', N().installing ? 'Installing…' : N().installed ? 'Install again' : 'Install on the phone', '', N().installed ? '' : 'primary')}</div>`;
  /** What's being copied, on every page of the phone, with a way to stop it. */
  const copying = () => N().busy ? `<div class="box device copying"><div class="col grow"><h3>Copying${N().step ? ' ' + esc(N().step) : ''}</h3><span class="sub ellipsis">${esc(N().busy)}</span></div>${btn('p:cancelFiles', 'Cancel', 'X')}</div>` : '';
  const gate = app => N().locked ? lockScreen() : !N().phone && !(app && N().linked) ? noPhone() : app && !N().linked ? noApp() : '';

  // ---------------------------------------------------------------- Phone

  const where = () => { const p = N(), w = p.wifi; return p.phone.cable ? 'By cable' : 'Encrypted, ' + (w ? 'over' : '') + (w ? ` “${esc(w.name)}”${w.band ? ', ' + esc(w.band) : ''}${w.rate ? `, ${Math.round(w.rate)} Mbps` : ''}` : 'over Wi-Fi'); };
  function figures() {
    const p = N(), t = p.status, f = [];
    if (t) {
      f.push(['Battery', `${t.battery}%${t.charging ? ', charging' : ''}`, !t.charging && t.battery <= 20]);
      if (t.heat) f.push(['Temperature', Math.round(t.heat) + ' °C', t.heat >= 43]);
      if (t.carrier) f.push(['Signal', `${t.net || ''} ${t.bars ?? 0} of 4`.trim(), t.bars === 0]);
      if (t.day != null) f.push(['Data today', gb(t.day)]);
      if (t.month != null) f.push(['Data this month', gb(t.month) + (p.set.limitGB ? ` of ${p.set.limitGB} GB` : ''), p.set.limitGB && t.month > p.set.limitGB * 8e8]);
      if (t.monthLaptop) f.push(['Of that, this laptop', gb(t.monthLaptop)]);
    }
    return `<div class="box status"><div class="apart"><div class="col grow"><h2 class="ellipsis">${esc(p.phone.model)}</h2><span class="sub">${where()}</span></div>${on('phoneSetup', 'Set up', 'text')}</div>${f.length ? `<dl>${f.map(([k, v, hot]) => `<div${hot ? ' class="hot"' : ''}><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>` : ''}</div>`;
  }
  const callCard = c => `<div class="box device callCard"><span class="circ">${icon('Phone', 20)}</span><div class="col grow"><h3>${esc(c.name || c.number || 'Unknown number')}</h3><span class="sub">${c.state === 'ringing' ? 'Incoming call' : 'On a call, on the phone'}</span></div>${c.state === 'ringing' ? btn('answerCall', 'Answer on phone', '', 'primary') + btn('silence', 'Silence') : ''}${btn('hangup', c.state === 'ringing' ? 'Reject' : 'End call', '', 'danger')}</div>`;
  const tool = (a, k, name, is, hint) => `<button class="tool${is ? ' on' : ''}" data-act="${a}" aria-pressed="${!!is}">${icon(k, 21)}<span>${is && hint ? hint : name}</span></button>`;
  function tools() {
    const p = N(), r = p.running;
    return section('Tools') + `<div class="toolGrid">${tool('control', 'MonitorSmartphone', 'Control', r.includes('control'), 'Stop control')}${tool('p:shot', 'Picture', 'Screenshot')}${tool('p:record', 'Record', 'Record screen', r.includes('record'), 'Stop recording')}${tool('p:sound', 'Volume', 'Sound here', r.includes('sound'), 'Stop sound')}${tool('p:recordMic', 'Mic', 'Record voice', r.includes('recordMic'), 'Stop recording')}${tool('micHere', 'Mic', 'Phone as mic', p.mic, 'Stop mic')}${tool('scanDoc', 'Scan', 'Scan document')}${tool('p:find', 'BellRing', 'Find phone', p.ringing, 'Stop ringing')}${tool('p:work', 'Work', 'Work mode', p.working, 'End work mode')}</div>`;
  }
  function webcam() {
    const c = N().cam, has = c.lenses.length > 1;
    const sub = c.starting ? 'Starting…' : c.on ? c.live ? `${c.height}p. In Zoom, Meet or Teams, choose “Sende Camera”. Not in the list? Close all windows of the browser and open it again.` : 'Waiting for the picture…' : c.problem || 'Use the phone’s camera in Zoom, Meet and Teams';
    return section('Phone as webcam') + `<div class="box"><div class="device"><span class="circ">${icon('Camera', 20)}</span><div class="col grow"><h3>${c.watching ? 'An app is using it' : c.on ? 'Webcam is on' : 'Webcam'}</h3><span class="sub">${esc(sub)}</span></div>${btn('p:camera', c.on ? 'Stop' : 'Start', '', c.on ? '' : 'primary')}</div>${c.on ? `<div class="camTools">${has ? `<label class="sub">Camera<select class="field" id="lens">${c.lenses.map((l, i) => `<option value="${esc(l.id)}"${l.id === c.lens ? ' selected' : ''}>${{ back: 'Back', front: 'Front', external: 'Other' }[l.facing] || 'Camera'} ${c.lenses.filter((x, j) => x.facing === l.facing && j <= i).length}</option>`).join('')}</select></label>` : ''}${btn('p:zoom:-1', 'Zoom out', 'Minus')}${btn('p:zoom:1', 'Zoom in', 'Plus')}${c.lenses.find(l => l.id === c.lens)?.facing === 'front' ? '' : btn('p:torch', 'Light', 'Torch', c.torch ? 'chosen' : '')}${btn('p:mirror', 'Mirror', 'Mirror', N().set.mirror ? 'chosen' : '')}${btn('p:turn', 'Turn', 'Rotate')}</div>` : ''}</div>`;
  }
  function favourites() {
    const p = N(), l = p.set.favourites;
    return section('Apps in their own window', on('allApps', 'All apps', 'text')) + `<div class="box apps">${l.length ? l.map(pkg => `<button class="app1${p.running.includes('app:' + pkg) ? ' on' : ''}" data-act="openApp:${esc(pkg)}">${pic(pkg, 46)}<span class="ellipsis">${esc(apps?.find(a => a.pkg === pkg)?.name || pkg.split('.').pop())}</span></button>`).join('') : '<span class="sub">Click All apps, and mark the ones you use with the star. They show up here.</span>'}</div>`;
  }
  function notifications() {
    const l = N().notes;
    return section('Notifications', l.length ? on('p:dismissAll', 'Clear all', 'text') : '', l.length || '') + (l.length ? `<div class="box list">${l.slice(0, 40).map((n, i) => `<div class="device noteRow">${pic(n.pkg, 36)}<div class="col grow"><span class="sub">${esc(n.app)}, ${ago(n.at)}</span><h3 dir="auto">${esc(n.title)}</h3>${n.text ? `<p dir="auto">${esc(n.text)}</p>` : ''}<div class="mini">${n.hasCode ? on('n:copyCode:' + i, 'Copy code', 'text') : ''}${n.reply ? on('n:reply:' + i, 'Reply', 'text') : ''}${(n.actions || []).slice(0, 3).map(a => on(`n:press-${a.n}:${i}`, esc(a.title), 'text')).join('')}${on('n:openNote:' + i, 'Open app', 'text')}${on('n:mute:' + i, N().set.muted.includes(n.pkg) ? 'Show pop-ups' : 'No pop-ups', 'text quiet')}</div></div>${on('n:dismiss:' + i, icon('X', 18), 'ic', 'Dismiss')}</div>`).join('')}</div>` : nothing('Bell', 'No notifications'));
  }
  const noScreen = () => !N().locked && !N().phone && N().linked ? noPhone() + (N().call ? callCard(N().call) : '') + notifications() : '';
  views.Phone = () => noScreen() || gate() || copying() + figures() + (N().call ? callCard(N().call) : '') + (N().problem ? `<p class="warning">${esc(N().problem)}</p>` : '') + (N().outdated ? `<div class="box device" style="margin-top:14px"><div class="col grow"><h3>The app on the phone is older</h3><span class="sub">Install the version that came with this one.</span></div>${btn('installApp', N().installing ? 'Installing…' : 'Update')}</div>` : '') + tools() + webcam() + favourites() + (N().linked ? notifications() : section('Calls, messages and notifications') + noApp());

  // ---------------------------------------------------------------- Messages

  const person = x => x.name || x.number || 'Unknown';
  const search = (id, text) => `<label class="search row">${icon('Search', 17)}<input id="${id}" data-keep placeholder="${text}" aria-label="${text}" value="${esc(find)}"></label>`;
  views.Messages = () => {
    const g = gate(true); if (g) return g;
    if (open) return `<div class="talk box"><div class="apart head">${on('threadClose', icon('Back'), 'ic', 'Back')}<div class="col grow"><h3 class="ellipsis">${esc(person(open))}</h3><span class="sub">${esc(open.name ? open.number : '')}</span></div>${on('callOpen', icon('Phone'), 'ic', 'Call')}</div><div id="lines">${!lines ? '<p class="sub">Loading…</p>' : lines.length ? lines.map((m, i) => `<div class="line${m.mine ? ' mine' : ''}"><p dir="auto">${esc(m.text)}</p><span class="sub">${m.failed ? 'Not sent. ' : ''}${when(m.at)}${m.hasCode ? ' ' + on('smsCode:' + i, 'Copy code', 'text') : ''}</span></div>`).join('') : '<p class="sub">No messages yet.</p>'}</div>${/[\d+]/.test(open.number) && !/[a-z]/i.test(open.number) ? `<div class="write"><textarea class="field" id="sms" data-keep rows="2" maxlength="2000" dir="auto" placeholder="Text message" aria-label="Text message"></textarea>${btn('smsSend', 'Send', 'Send', 'primary')}</div><p class="tiny">Sent as an SMS from your phone, at your plan’s price.</p>` : '<p class="tiny">You can’t answer this sender.</p>'}</div>`;
    const q = find.trim().toLowerCase(), hit = x => !q || `${x.name} ${x.number} ${x.text || ''}`.toLowerCase().includes(q);
    const rows = box === 'Messages' ? threads?.filter(hit).map((t, i) => `<div class="device click2" tabindex="0" role="button" data-act="thread:${t.thread}"><span class="circ">${initial(person(t))}</span><div class="col grow"><h3 class="ellipsis">${esc(person(t))}</h3><span class="sub ellipsis" dir="auto">${t.mine ? 'You: ' : ''}${esc(t.text)}</span></div>${t.unread ? `<span class="badge">${t.unread}</span>` : ''}<span class="sub">${ago(t.at)}</span></div>`)
      : box === 'Calls' ? calls?.filter(hit).map(c => `<div class="device"><span class="circ">${icon(c.type === 2 ? 'ArrowUpRight' : 'ArrowDownLeft', 18)}</span><div class="col grow"><h3 class="ellipsis">${esc(person(c))}</h3><span class="sub${c.type === 3 ? ' missed' : ''}">${{ 1: 'Incoming', 2: 'Outgoing', 3: 'Missed', 5: 'Rejected', 6: 'Blocked' }[c.type] || 'Call'}, ${when(c.at)}${c.seconds ? `, ${Math.max(1, Math.round(c.seconds / 60))} min` : ''}</span></div>${c.number ? on('call:' + c.number, icon('Phone', 18), 'ic', 'Call ' + person(c)) + on('write:' + c.number, icon('Message', 18), 'ic', 'Message ' + person(c)) : ''}</div>`)
        : people?.filter(hit).slice(0, 200).map(c => `<div class="device"><span class="circ">${initial(c.name)}</span><div class="col grow"><h3 class="ellipsis">${esc(person(c))}</h3><span class="sub">${esc(c.number)}</span></div>${on('call:' + c.number, icon('Phone', 18), 'ic', 'Call ' + c.name)}${on('write:' + c.number, icon('Message', 18), 'ic', 'Message ' + c.name)}</div>`);
    return `<div class="apart filters"><div class="tabs row" role="group" aria-label="Show">${['Messages', 'Calls', 'Contacts'].map(t => on('box:' + t, t, t === box ? 'chosen' : '')).join('')}</div><div class="row">${btn('dialPad', 'Dial', 'Phone')}${search('find', 'Search')}</div></div>${!rows ? '<p class="sub">Loading…</p>' : rows.length ? `<div class="box list">${rows.join('')}</div>` : nothing('Message', q ? 'Nothing found' : 'Nothing here yet')}`;
  };
  async function load() {
    if (N().locked || !N().linked) return;
    if (box === 'Messages') threads = await P('threads') || threads || []; else if (box === 'Calls') calls = await P('calls') || calls || []; else people = await P('contacts') || people || [];
    people ||= await P('contacts') || null;
    draw();
  }
  async function loadLines() { const t = open; if (!t) return; const l = t.thread ? await P('thread', t.thread) : []; if (open === t) { lines = (l || []).reverse(); draw(); const e = $('#lines'); if (e) e.scrollTop = e.scrollHeight; } }
  const nameFor = n => people?.find(p => last9(p.number) === last9(n))?.name || '';

  // ---------------------------------------------------------------- Files

  views['Phone files'] = () => {
    const g = gate(); if (g) return g;
    const parts = dir.split('/').slice(2), n = picked.size, p = N();
    return copying() + `<div class="apart filters"><nav class="crumbs" aria-label="Folder">${on('dir:0', 'Phone', 'text')}${parts.map((x, i) => `<span class="sub">/</span>${on('dir:' + (i + 1), esc(x), 'text')}`).join('')}</nav><div class="row">${n ? btn('takeFiles', `Copy ${n} here`, 'Download', 'primary') + btn('deleteFiles', 'Delete', 'Trash2') : btn('putFiles', 'Add files', 'FilePlus2')}</div></div>${failed ? `<div class="empty box">${icon('FolderOpen', 30)}${esc(failed)}${btn('again', 'Try again')}</div>` : !list ? '<p class="sub">Loading…</p>' : list.length ? `<div class="box list">${list.slice(0, 1000).map((f, i) => `<div class="device fileRow"><input type="checkbox" data-file="${i}" aria-label="Choose ${esc(f.name)}"${picked.has(f.name) ? ' checked' : ''}><button class="grow row" data-act="openEntry:${i}"><span class="thumb glyph">${icon(f.dir ? 'FolderOpen' : kind(f.name), 22)}</span><span class="col grow"><h3 class="ellipsis">${esc(f.name)}</h3><span class="sub">${f.dir ? '' : size(f.size) + ', '}${when(f.at)}</span></span></button></div>`).join('')}</div>${list.length > 1000 ? '<p class="tiny">Showing the first 1000.</p>' : ''}` : nothing('FolderOpen', 'This folder is empty')}`
      + section('Photo backup') + `<div class="box">${flip('p:toggle:backup', p.set.backup, 'Copy new photos by themselves', p.set.backedUp ? `${p.set.backedUp} copied so far` : 'New photos and videos come to this computer while the phone is connected.')}<div class="setting"><div class="col grow"><h3>Save to</h3><span class="sub path">${esc(p.set.backupTo)}</span></div>${btn('p:openBackup', 'Open')}${btn('p:backupTo', 'Change')}</div><div class="setting"><div class="col grow"><h3>Copy all photos now</h3><span class="sub">What’s already there is skipped.</span></div>${btn('p:backupAll', 'Start')}</div></div>`;
  };
  async function go(to) { dir = to; list = null; picked.clear(); draw(); let l = null; failed = ''; try { l = await sende.act('companion', 'files', to); } catch (e) { failed = clean(e.message); if (failed === 'setup') failed = 'The phone isn’t connected.'; } if (dir === to) { list = l; draw(); } }

  // ---------------------------------------------------------------- Security

  let past = null;
  const GROUPS = { messages: 'messages and calls', files: 'files', camera: 'screen, camera and microphone' };
  const mark = { good: 'Good', warn: 'Could be better', bad: 'Needs attention', off: 'Not known' };
  const line = ([is, title, sub, action = '']) => `<div class="setting"><span class="mark ${is}" role="img" aria-label="${mark[is]}"></span><div class="col grow"><h3>${title}</h3><span class="sub">${sub}</span></div>${action}</div>`;
  function lines2() {
    const p = N(), s = p.safety, c = s.checks || {}, kinds = { safe: ['good', 'Everything between this laptop and the phone is encrypted with TLS 1.3.'], android: ['good', 'Encrypted by Android’s Wireless debugging.'], cable: ['good', 'By cable, so nothing goes through the air.'] };
    const [is, text] = kinds[p.kind || (p.linked && s.pinned ? 'safe' : '')] || ['off', s.pinned ? 'The phone isn’t connected now. Sende connects only with encryption.' : 'Not paired yet.'];
    const list = [
      [is, 'Encrypted connection', text],
      [s.pinned ? 'good' : 'warn', 'This is your phone', s.pinned ? s.checkedAt ? `Its secret key was checked ${when(s.checkedAt)}.` : 'Its secret key is checked at every connection.' : 'Pair the phone, so Sende can tell it from any other.'],
      [s.places.length ? 'good' : 'warn', 'Trusted places', s.places.length ? `Sende looks for the phone only on: ${s.places.map(esc).join(', ')}.` : 'No Wi-Fi is trusted yet.', s.places.length || s.refused.length ? btn('placesAsk', 'Change') : ''],
      [!p.linked ? 'off' : s.asks.length === 3 ? 'good' : s.asks.length ? 'warn' : 'bad', 'Fingerprint first', !p.linked ? 'Shown when the phone is connected.' : `${s.asks.length ? 'Asked for ' + s.asks.map(g => GROUPS[g]).join('; ') + '.' : 'Off.'} Change it on the phone: My laptop, Security.`],
      [p.hasLock ? 'good' : 'warn', 'PIN for messages, codes and files', p.hasLock ? 'On. Your phone’s fingerprint opens it too.' : 'Off. Anyone at this laptop can open them.', btn('lockAsk', p.hasLock ? 'Remove' : 'Set a PIN')],
      [p.set.leave ? 'good' : 'warn', 'Lock Windows when I walk away', p.set.leave ? 'On.' : 'Off.', btn('p:toggle:leave', p.set.leave ? 'Turn off' : 'Turn on')],
      [c.wifi === 'WPA3' || c.wifi === 'WPA2' ? 'good' : c.wifi ? 'bad' : 'off', 'Wi-Fi password protection', c.wifi === 'open' ? 'This Wi-Fi has no real protection. Sende’s own encryption still works.' : c.wifi ? `This Wi-Fi uses ${c.wifi}.` : 'Windows doesn’t say.'],
      [c.disk === true ? 'good' : c.disk === false ? 'warn' : 'off', 'Encrypted disk', c.disk ? 'If the laptop is stolen, its files can’t be read.' : c.disk === false ? 'Off. You can turn on device encryption in Windows Settings, Privacy and security.' : 'Windows doesn’t say.'],
      [c.readers === 0 ? 'good' : c.readers > 0 ? 'warn' : 'off', 'The key to your phone', c.readers === 0 ? 'Only you can read it on this laptop.' : c.readers > 0 ? 'Another account on this laptop can read the key that opens your phone’s debugging.' : 'Windows doesn’t say.', c.readers > 0 ? btn('keyAsk', 'Fix') : ''],
    ];
    return list;
  }
  views.Security = () => {
    const p = N(); if (p.locked) return lockScreen();
    const l = lines2(), good = l.filter(x => x[0] === 'good').length;
    const rows = past?.map(x => `<div class="device"><div class="col grow"><h3>${esc(x.what)}</h3><span class="sub">${when(x.at)}${x.until ? `, ${x.until - x.at < 60000 ? 'less than a minute' : Math.round((x.until - x.at) / 60000) + ' min'}` : x.until === 0 ? ', now' : ''}${x.where ? ', ' + esc(x.where) : ''}</span></div></div>`);
    return section('Protection', on('p:check', 'Check again', 'text'), `${good} of ${l.length}`) + `<div class="box">${l.map(line).join('')}</div>`
      + section('More') + `<div class="box">${flip('p:toggle:alarm', p.set.alarm, 'Laptop guard', 'If someone unplugs the locked laptop, your phone rings. Works while the laptop is awake and the phone is connected.')}${flip('p:toggle:privatePopups', p.set.privatePopups, 'Private pop-ups', 'Others don’t see your messages and codes while you share your screen.')}<div class="setting"><div class="col grow"><h3>Pause the connection</h3><span class="sub">${p.paused ? 'Paused now.' : 'Sende lets go of the phone until you continue.'}</span></div>${btn('p:pause', p.paused ? 'Continue' : 'Pause')}</div></div><p class="tiny">In an emergency, use “Stop the laptop now” on the phone: My laptop, Security. You can also add it to the phone’s quick settings.</p>`
      + section('What was used', past?.length ? on('clearPast', 'Clear', 'text') : '') + (!rows ? '<p class="sub">Loading…</p>' : rows.length ? `<div class="box list">${rows.join('')}</div>` : nothing('History', 'Nothing yet')) + '<p class="tiny">Kept for 90 days on this laptop. Never names, texts or file names.</p>';
  };
  const loadPast = async () => { past = await P('history') || []; draw(); };

  // ---------------------------------------------------------------- Voice

  let phrases = null;
  const mb = n => n >= 1e9 ? (n / 1e9).toFixed(2) + ' GB' : Math.round(n / 1e6) + ' MB';
  function engine() {
    const v = N().voice;
    if (v.ready) return `<div class="box"><div class="device"><span class="circ">${icon('Mic', 20)}</span><div class="col grow"><h3>Ready</h3><span class="sub">${v.error ? esc(v.error) : 'Open My laptop on the phone, hold the button and speak English. The text goes where the cursor is.'}</span></div></div></div>`;
    if (v.getting) return `<div class="box"><div class="device"><span class="circ">${icon('Download', 20)}</span><div class="col grow"><h3>Downloading the voice model</h3><span class="sub">${mb(v.got)} of ${mb(v.size)}</span></div>${btn('p:voiceCancel', 'Cancel', 'X')}</div><progress max="${v.size}" value="${v.got}" aria-label="Download" style="width:100%"></progress></div>`;
    return `<div class="box"><div class="device"><span class="circ">${icon('Mic', 20)}</span><div class="col grow"><h3>One download for typing by voice</h3><span class="sub">${v.error ? esc(v.error) : `${mb(v.size)}, once. On a phone’s hotspot it uses mobile data. After that, your voice never leaves this laptop.`}</span></div>${btn('p:voiceGet', 'Download', 'Download', 'primary')}</div></div>`;
  }
  views.Voice = () => {
    const p = N(); if (p.locked) return lockScreen();
    const v = p.voice;
    return section('Typing by voice') + engine() + `<div class="box" style="margin-top:14px">${flip('p:toggle:cleanText', v.clean, 'Clean text', 'Leaves out “um” and repeated words. Off: exactly what you say.')}</div>`
      + section('My words', btn('wordAsk', 'Add', 'Plus'), v.words.length || '') + (v.words.length ? `<div class="box list">${[...v.words].reverse().map(w => `<div class="device"><div class="col grow"><h3 dir="auto">${esc(w.write)}</h3><span class="sub">${w.heard ? `Corrected ${w.heard === 1 ? 'once' : w.heard + ' times'}` : 'Added by you'}</span></div>${on('p:dropWord:' + w.write, icon('X', 18), 'ic', 'Forget ' + w.write)}</div>`).join('')}</div>` : '<div class="box"><span class="sub">Names and words Sende should know. Add them here, or tap a wrong word on the phone and correct it.</span></div>')
      + section('Saved phrases', btn('phraseAsk', 'Add', 'Plus'), phrases?.length || '') + (phrases?.length ? `<div class="box list">${phrases.map((x, i) => `<div class="device"><div class="col grow"><h3>${esc(x.name)}</h3><span class="sub ellipsis" dir="auto">${esc(x.text.replace(/\s+/g, ' '))}</span></div>${on('phraseAsk:' + i, 'Change', 'text')}${on('phraseDrop:' + i, icon('X', 18), 'ic', 'Delete ' + x.name)}</div>`).join('')}</div>` : '<div class="box"><span class="sub">Say “my address”, and the whole address is typed. Don’t save passwords here.</span></div>')
      + (v.reminders.length ? section('Reminders', '', v.reminders.length) + `<div class="box list">${v.reminders.slice().sort((a, b) => a.at - b.at).map(r => `<div class="device"><div class="col grow"><h3 dir="auto">${esc(r.what)}</h3><span class="sub">${when(r.at)}${r.phone ? ', also on the phone' : ''}</span></div>${on('p:unremind:' + r.id, icon('X', 18), 'ic', 'Delete')}</div>`).join('')}</div>` : '')
      + section('What you can say with Command') + '<div class="box"><p class="sub">“Open Chrome”, “switch to Word”, “close the window”, “new line”, “delete that”, “undo”, “select all”, “copy”, “paste”, “save”, “scroll down”, “next slide”, “volume up”, “mute”, “pause the music”, “search for …”, “start the webcam”, “work mode”, “lock the laptop”, “remind me at 5 to call Ali”.</p></div>';
  };
  const loadPhrases = async () => { phrases = await P('phraseList') || []; draw(); };

  // ---------------------------------------------------------------- Automatic, in Settings

  const ruleText = r => { const a = N().auto; return [r.when === 'time' ? `Every day at ${esc(r.at)}` : esc(a.when[r.when]), r.then.map(t => esc(a.then[t]) + (r.arg && (t === 'open' || t === 'phrase') ? ': ' + esc(r.arg) : '')).join(', ') + (r.back ? ', and back again afterwards' : '')]; };
  const automatic = () => { const a = N().auto; return section('Automatic', btn('ruleAsk', 'New rule', 'Plus')) + `<div class="box">${a.rules.map((r, i) => { const [x, y] = ruleText(r); return `<div class="setting"><div class="col grow"><h3>${x}</h3><span class="sub">${y}</span></div>${on('ruleAsk:' + i, 'Change', 'text')}<button role="switch" aria-checked="${!!r.on}" aria-label="${x}" class="switch" data-act="ruleFlip:${i}"></button></div>`; }).join('') || '<span class="sub">No rules</span>'}</div>`
    + section('Buttons on the phone') + `<div class="box">${a.buttons.map(b => `<div class="setting"><div class="col grow"><h3>${esc(b.name)}</h3><span class="sub">${b.list.map(x => esc(x.label)).join(', ')}</span></div>${on('rowAsk:' + b.id, 'Change', 'text')}</div>`).join('')}</div>`; };
  const options = (all, is) => Object.entries(all).map(([k, t]) => `<option value="${k}"${k === is ? ' selected' : ''}>${esc(t)}</option>`).join('');

  // ---------------------------------------------------------------- in the ordinary pages

  PAGES.splice(1, 0, ['Phone', 'Smartphone', () => N()?.waitingNotes || 0], ['Messages', 'Message'], ['Phone files', 'FolderOpen'], ['Voice', 'Mic'], ['Security', 'Shield']);
  more.home = () => !N() ? '' : N().setup && (N().outdated || !N().installed) && !N().locked ? section('My phone') + `<div class="box"><div class="device"><span class="circ">${icon('Shield', 20)}</span><div class="col grow"><h3>One click left</h3><span class="sub">${N().installed ? 'Update' : 'Install'} the app on your phone. After that, everything between the two is encrypted.</span></div>${btn('installApp', N().installing ? 'Installing…' : N().installed ? 'Update' : 'Install', '', 'primary')}</div></div>` : section('My phone', on('page:Phone', 'Open ' + icon('ArrowRight', 16), 'text')) + `<div class="box"><div class="device"><span class="circ">${icon('MonitorSmartphone', 20)}</span><div class="col grow"><h3>${N().phone ? esc(N().phone.model) : N().linked ? 'My phone' : 'Not connected'}</h3><span class="sub">${N().phone ? where() + (N().status ? `, battery ${N().status.battery}%` : '') : N().paused ? 'Paused' : N().linked ? 'Messages, calls and voice are connected' : N().waiting || 'Control, calls, messages, webcam and files'}</span></div>${btn('control', N().running.includes('control') ? 'Stop control' : 'Control')}${btn('p:camera', N().cam.on ? 'Stop webcam' : 'Webcam')}</div></div>`;
  more.settings = () => {
    const p = N(); if (!p) return ''; if (p.locked) return section('My phone') + lockScreen();
    const w = p.set.work;
    return section('My phone', on('phoneSetup', 'Set up', 'text')) + `<div class="box">${flip('p:toggle:popups', p.set.popups, 'Pop-ups for notifications', 'At the corner of the screen. Calls always pop up.')}${flip('p:toggle:clip', p.set.clip, 'Shared clipboard', p.clipOn ? 'On. Copy on one, paste on the other.' : 'Copy on one, paste on the other.')}${flip('p:toggle:screenOff', p.set.screenOff, 'Phone screen off while controlling', 'Saves battery and heat.')}<div class="setting"><div class="col grow"><h3>Mobile data limit</h3><span class="sub">${p.set.limitGB ? `${p.set.limitGB} GB a month. Sende warns at 80% and 100%.` : 'Sende can warn before your plan runs out.'}</span></div>${btn('limitAsk', 'Change')}</div>${flip('p:saver', p.wifi?.saver, 'Windows data saver on this Wi-Fi', p.wifi ? `Windows waits with big updates while on “${esc(p.wifi.name)}”. Your browsing isn’t slowed.` : 'This computer isn’t on Wi-Fi.')}<div class="setting"><div class="col grow"><h3>Work mode</h3><span class="sub">${[w.quiet && 'Phone on Do not disturb', w.screenOff && 'Phone screen off', w.saver && 'Data saver on', w.apps.length && 'Opens ' + w.apps.map(a => esc(a.name)).join(', ')].filter(Boolean).join(', ') || 'Nothing chosen'}</span></div>${btn('workAsk', 'Change')}</div>${flip('p:toggle:keys', p.set.keys, 'Keyboard shortcuts', p.set.keys ? Object.values(p.keys).map(([k, t]) => `${t}: ${k.replace('Control', 'Ctrl').replace(/\+/g, ' + ')}`).join('<br>') : 'For calls, WhatsApp, screenshots and more, in any app.')}</div>`
      + section('Safety') + `<div class="box">${flip('lockAsk', p.hasLock, 'PIN for messages, codes and files', p.hasLock ? 'Locks after 10 minutes without touching the computer.' : 'For when others use this computer.')}${p.hasLock ? `<div class="setting"><div class="col grow"><h3>Lock now</h3></div>${btn('p:lockNow', 'Lock')}</div>` : ''}${flip('p:toggle:leave', p.set.leave, 'Lock Windows when I walk away', 'When the phone has been gone for a minute and nobody touches the computer.')}<div class="setting"><div class="col grow"><h3>Security check</h3><span class="sub">Encryption, trusted places, fingerprint and what was used.</span></div>${btn('page:Security', 'Open')}</div></div>`
      + section('Sende on this laptop') + `<div class="box">${flip('p:toggle:stay', p.set.stay, 'Keep running when I close the window', 'Sende stays by the clock, so calls, messages and photo backup go on.')}${flip('p:toggle:login', p.set.login, 'Start with Windows', 'Without opening the window.')}</div>`
      + automatic();
  };
  more.open = v => {
    find = '';
    if (v === 'Messages') { open = null; load(); }
    if (v === 'Phone files' && N().phone && !N().locked) go(dir);
    if (v === 'Phone') getApps();
    if (v === 'Security') { P('check'); loadPast(); }
    if (v === 'Voice' && !N().locked) loadPhrases();
  };
  more.dropText = () => view === 'Phone files' && N().phone && !N().locked ? 'Drop to copy to the phone' : '';
  more.drop = paths => { if (!more.dropText()) return false; P('putFiles', dir, paths).then(n => { if (n) say(`Copied ${files(n)} to the phone`); go(dir); }); return true; };
  function getApps() { if (apps || !N()?.linked || N().locked) return; return loadingApps ||= P('apps').then(l => { apps = l || null; loadingApps = null; drawn = ''; draw(); }); }
  // Things that arrive after the page was opened: the phone, the unlocked PIN.
  let was = '';
  more.drawn = () => { const now = `${N()?.linked}${N()?.locked}${!!N()?.phone}${view}`; if (now === was) return; was = now; if (view === 'Phone') getApps(); if (view === 'Messages' && !threads) load(); if (view === 'Phone files' && (!list || failed) && N()?.phone && !N().locked) go(dir); if (N()?.locked) { threads = lines = calls = people = open = list = null; } };

  // ---------------------------------------------------------------- dialogs and buttons

  function appList() {
    const q = appFind.toLowerCase(), l = (apps || []).filter(a => a.name.toLowerCase().includes(q));
    return l.map(a => `<div class="row pickApp"><button class="grow row" data-act="openApp:${esc(a.pkg)}">${pic(a.pkg, 34)}<span class="ellipsis">${esc(a.name)}</span></button><button class="ic${N().set.favourites.includes(a.pkg) ? ' star' : ''}" data-act="fav:${esc(a.pkg)}" aria-pressed="${N().set.favourites.includes(a.pkg)}" aria-label="Favourite: ${esc(a.name)}">${icon('Star', 18)}</button></div>`).join('') || '<p class="sub">Nothing found</p>';
  }
  const write = (number, name) => { box = 'Messages'; const t = threads?.find(x => last9(x.number) === last9(number)); open = t || { thread: 0, number, name: name || nameFor(number) }; lines = null; draw(); loadLines().then(() => $('#sms')?.focus()); };
  const call = number => modal('Call ' + (nameFor(number) || number) + '?', `<p>${esc(number)}. The call runs on your phone; talk through it as usual.</p>`, 'callNow:' + number, 'Call');

  let editing = null;
  Object.assign(names, {
    wordAsk: () => { modal('Add a word', '<p>Write it exactly as it should appear, such as a name or a company.</p><input class="field" id="newWord" maxlength="80" dir="auto" autocomplete="off" aria-label="Word">', 'wordSave', 'Add'); $('#newWord').focus(); },
    wordSave: async () => { const e = $('#newWord'); if (!e.value.trim()) return e.focus(); await P('addWord', e.value); dialog.close(); },
    phraseAsk: i => { const x = editing = i === '' || i === undefined ? null : phrases[i]; modal(x ? 'Change the phrase' : 'Add a phrase', `<label class="sub">What you say<input class="field" id="phName" maxlength="60" placeholder="My address" value="${esc(x?.name || '')}"></label><label class="sub">What is typed<textarea class="field" id="phText" rows="4" maxlength="5000" dir="auto">${esc(x?.text || '')}</textarea></label><p class="warning" id="phError" role="alert"></p>`, 'phraseSave', 'Save'); $('#phName').focus(); },
    phraseSave: async () => { try { await sende.act('companion', 'setPhrase', $('#phName').value, $('#phText').value, editing?.name); dialog.close(); loadPhrases(); } catch (e) { $('#phError').textContent = clean(e.message); } },
    phraseDrop: async i => { await P('dropPhrase', phrases[i].name); loadPhrases(); },
    ruleFlip: i => { const l = N().auto.rules.map(r => ({ ...r })); l[i].on = !l[i].on; P('setRules', l); },
    ruleAsk: i => {
      const a = N().auto, r = i === '' || i === undefined ? { when: 'connect', then: ['backup'] } : a.rules[i]; editing = i === '' || i === undefined ? -1 : Number(i);
      modal(editing < 0 ? 'New rule' : 'Change the rule', `<label class="sub">When<select class="field" id="ruWhen">${options(a.when, r.when)}</select></label><label class="sub" id="ruTimeBox"${r.when === 'time' ? '' : ' hidden'}>Time<input class="field" type="time" id="ruTime" value="${esc(r.at || '09:00')}"></label><label class="sub">Then<select class="field" id="ruThen">${options(a.then, r.then[0])}</select></label><label class="sub" id="ruArgBox"${['open', 'phrase'].includes(r.then[0]) ? '' : ' hidden'}>Name of the program or phrase<input class="field" id="ruArg" maxlength="120" value="${esc(r.arg || '')}"></label><p class="warning" id="ruError" role="alert"></p>${editing < 0 ? '' : btn('ruleDrop', 'Delete this rule', 'Trash2')}`, 'ruleSave', 'Save');
    },
    ruleSave: async () => {
      const l = N().auto.rules.map(r => ({ ...r })), w = $('#ruWhen').value, t = $('#ruThen').value, arg = $('#ruArg').value.trim(), needs = ['open', 'phrase'].includes(t);
      if (needs && !arg) { $('#ruError').textContent = 'Type the name too.'; return $('#ruArg').focus(); }
      const r = { id: editing < 0 ? '' : l[editing].id, on: editing < 0 ? true : l[editing].on, when: w, then: [t], ...(w === 'time' ? { at: $('#ruTime').value } : {}), ...(needs ? { arg } : {}), ...(w === 'meeting' && ['quiet', 'work', 'webcam'].includes(t) ? { back: true } : {}) };
      if (editing < 0) l.push(r); else l[editing] = r;
      try { await sende.act('companion', 'setRules', l); dialog.close(); } catch (e) { $('#ruError').textContent = clean(e.message); }
    },
    ruleDrop: () => { const l = N().auto.rules.filter((_, i) => i !== editing); dialog.close(); P('setRules', l); },
    rowAsk: id => { const b = N().auto.buttons.find(x => x.id === id); editing = id; modal('Buttons for ' + b.name, `<p>What the button says, and the keys it presses, such as Ctrl + Shift + M.</p>${[0, 1, 2, 3].map(i => `<div class="row" style="margin-top:8px"><input class="field" data-bl maxlength="14" aria-label="Button ${i + 1}" value="${esc(b.list[i]?.label || '')}"><input class="field" data-bk maxlength="40" aria-label="Keys of button ${i + 1}" value="${esc((b.list[i]?.keys || '').split('+').map(x => x.length > 1 ? x[0].toUpperCase() + x.slice(1) : x.toUpperCase()).join(' + '))}"></div>`).join('')}<p class="warning" id="rowError" role="alert"></p>${b.own ? btn('rowReset', 'Back to the ready-made ones', 'Rotate') : ''}`, 'rowSave', 'Save'); },
    rowSave: async () => { const l = [...dialog.querySelectorAll('[data-bl]')].map((e, i) => ({ label: e.value, keys: dialog.querySelectorAll('[data-bk]')[i].value })).filter(x => x.label.trim() || x.keys.trim()); if (!l.length) { $('#rowError').textContent = 'Leave at least one button.'; return; } try { await sende.act('companion', 'setButtons', editing, l); dialog.close(); } catch (e) { $('#rowError').textContent = clean(e.message); } },
    rowReset: () => { dialog.close(); P('setButtons', editing, null); },
    trustHere: () => P('trustPlace', N().safety.here),
    unlockPhone: async () => { try { await sende.act('companion', 'unlockPhone'); more.open(view); } catch (e) { say(clean(e.message)); } },
    clearPast: async () => { await P('clearHistory'); loadPast(); },
    placesAsk: () => { const s = N().safety, one = (n, t) => `<div class="row pickApp"><span class="grow ellipsis">${esc(n)}</span><span class="sub">${t}</span>${btn('forgetPlace:' + n, 'Forget')}</div>`; modal('Trusted places', `<p>Sende looks for your phone only on these networks. It asks again about one you forget.</p>${s.places.map(n => one(n, 'Trusted')).join('')}${s.refused.map(n => one(n, 'Not used')).join('')}`, 'close', 'Done', ''); },
    forgetPlace: n => { dialog.close(); P('forgetPlace', n); },
    keyAsk: () => modal('Keep the key to yourself?', '<p>Android’s debugging key opens your phone to programs on this laptop. Another account on it can read that key now, probably one that a program made for itself.</p><p>Sende takes away that account’s access to this one file. Your own programs, such as Android Studio, keep working.</p>', 'keyFix', 'Fix it'),
    keyFix: async () => { dialog.close(); await P('tidyKey'); if (N().safety.checks?.readers === 0) say('Only you can read it now'); },
    p: v => { const [what, ...a] = v.split(':'); P(what, ...a); },
    control: () => P('control'),
    openApp: pkg => { if (dialog.open) dialog.close(); P('openApp', pkg, apps?.find(a => a.pkg === pkg)?.name); },
    fav: async pkg => { await P('favourite', pkg); const l = N().set.favourites; if (!l.includes(pkg)) l.push(pkg); else l.splice(l.indexOf(pkg), 1); $('#appRows').innerHTML = appList(); draw(); },
    allApps: async () => { if (!N().linked) return say('Install Sende on the phone first.'); appFind = ''; if (!apps) say('Loading your apps…'); await getApps(); if (!apps) return; modal('Apps on the phone', `<label class="search row">${icon('Search', 17)}<input id="appFind" placeholder="Search apps" aria-label="Search apps"></label><div id="appRows">${appList()}</div>`); $('#appFind').focus(); },
    scanDoc: async () => { if (await P('scan') !== undefined || N().linked) say('Scan it with the phone. The PDF arrives here.'); },
    installApp: async () => { if (N().installing) return; try { await sende.act('companion', 'install'); say('Installed on the phone'); } catch (e) { say(clean(e.message)); } },
    lookAgain: () => P('look'), answerCall: () => P('answer'), hangup: () => P('hangup'), silence: () => P('silence'),
    unlock: async () => { const e = $('#unlockPin'), v = e.value; e.value = ''; try { await sende.act('companion', 'unlock', v); more.open(view); } catch (x) { say(clean(x.message)); e.focus(); } },
    n: v => { const [what, i] = v.split(':'), n = N().notes[i]; if (!n) return; if (what === 'reply') { modal('Reply to ' + n.title, `<p dir="auto">${esc(n.text)}</p><textarea class="field" id="noteReply" rows="3" maxlength="2000" dir="auto" aria-label="Reply"></textarea>`, 'noteSend:' + n.key, 'Send'); $('#noteReply').focus(); } else if (what.startsWith('press-')) P('press', n.key, what.slice(6)); else if (what === 'mute') P('mute', n.pkg); else P(what, n.key).then(() => { if (what === 'copyCode') say('Code copied. It leaves the clipboard after a minute.'); }); },
    noteSend: async key => { const t = $('#noteReply').value; if (!t.trim()) return; try { await sende.act('companion', 'reply', key, t); dialog.close(); say('Sent'); } catch (e) { say(clean(e.message)); } },
    box: t => { box = t; find = ''; draw(); load(); },
    thread: id => { open = threads.find(t => t.thread === Number(id)); lines = null; draw(); loadLines(); }, threadClose: () => { open = null; draw(); load(); },
    write: n => write(n), call, callOpen: () => call(open.number), callNow: async n => { dialog.close(); await P('dial', n); },
    smsCode: async i => { await P('smsCode', open.thread, lines[i].id); say('Code copied. It leaves the clipboard after a minute.'); },
    smsSend: async () => { const e = $('#sms'), t = e.value, to = open; if (!t.trim()) return e.focus(); e.disabled = true; try { await sende.act('companion', 'sendSms', to.number, t); const x = $('#sms'); if (x) x.value = ''; } catch (x) { say(clean(x.message)); } const x = $('#sms'); if (x) { x.disabled = false; x.focus(); } setTimeout(async () => { threads = await P('threads') || threads; if (open === to && !to.thread) open = threads?.find(y => last9(y.number) === last9(to.number)) || open; loadLines(); }, 900); },
    dialPad: () => { modal('Dial a number', '<input class="field" id="dialNumber" inputmode="tel" maxlength="30" autocomplete="off" aria-label="Number"><p class="tiny">The call runs on your phone.</p>', 'dialGo', 'Call'); $('#dialNumber').focus(); }, dialGo: () => { const n = $('#dialNumber').value.trim(); if (n) { dialog.close(); P('dial', n); } },
    dir: i => go(dir.split('/').slice(0, Number(i) + 2).join('/')),
    openEntry: i => { const f = list[i], p = dir + '/' + f.name; if (f.dir) go(p); else { say('Opening ' + f.name); P('openPhoneFile', p); } },
    takeFiles: async () => { const n = await P('takeFiles', [...picked].map(x => dir + '/' + x)); if (n) { say('Copied'); picked.clear(); draw(); } },
    again: () => go(dir),
    putFiles: async () => { const n = await P('putFiles', dir); if (n) { say('Copied to the phone'); go(dir); } },
    deleteFiles: () => modal('Delete from the phone?', `<p>${files(picked.size).replace('file', 'item')} will be deleted from the phone for good. This can’t be undone.</p><ul class="names">${[...picked].slice(0, 6).map(x => `<li>${esc(x)}</li>`).join('')}${picked.size > 6 ? `<li>and ${picked.size - 6} more</li>` : ''}</ul>`, 'deleteNow', 'Delete', 'Cancel', true),
    deleteNow: async () => { dialog.close(); await P('deleteFiles', [...picked].map(x => dir + '/' + x)); go(dir); },
    limitAsk: () => { modal('Mobile data limit', `<p>How many GB does your plan have each month? Leave it empty for no warning.</p><input class="field" id="limitGb" inputmode="decimal" value="${N().set.limitGB || ''}" aria-label="GB a month">`, 'limitSet', 'Save'); $('#limitGb').select(); }, limitSet: () => { P('limit', $('#limitGb').value.replace(',', '.')); dialog.close(); },
    lockAsk: () => { if (N().hasLock) return P('setLock', ''); modal('PIN for messages, codes and files', '<p>Choose 4 to 8 digits. Calls can still be answered without it.</p><input class="field code" id="newLock" type="password" inputmode="numeric" maxlength="8" autocomplete="off" aria-label="PIN"><p class="warning" id="lockError" role="alert"></p>', 'lockSet', 'Save'); $('#newLock').focus(); },
    lockSet: async () => { try { await sende.act('companion', 'setLock', $('#newLock').value || '-'); dialog.close(); } catch (e) { $('#lockError').textContent = clean(e.message); } },
    workAsk: () => { const w = N().set.work, c = (id, t, is) => `<label class="check"><input type="checkbox" data-work="${esc(id)}"${is ? ' checked' : ''}>${esc(t)}</label>`; modal('Work mode', `<p>What should happen when you switch it on?</p>${c('quiet', 'Phone on Do not disturb', w.quiet)}${c('screenOff', 'Phone screen off', w.screenOff)}${c('saver', 'Windows data saver', w.saver)}${N().set.favourites.map(f => c('app:' + f, 'Open ' + (apps?.find(a => a.pkg === f)?.name || f), w.apps.some(a => a.pkg === f))).join('')}${N().set.favourites.length ? '' : '<p class="tiny">Mark apps with a star on the Phone page to open them too.</p>'}`, 'workSave', 'Save'); },
    workSave: () => { const on = [...dialog.querySelectorAll('[data-work]:checked')].map(e => e.dataset.work); P('workSet', { quiet: on.includes('quiet'), screenOff: on.includes('screenOff'), saver: on.includes('saver'), apps: on.filter(x => x.startsWith('app:')).map(x => ({ pkg: x.slice(4), name: apps?.find(a => a.pkg === x.slice(4))?.name || x.slice(4) })) }); dialog.close(); },
    phoneSetup: () => { modal('Connect without a cable', `<div class="stack"><p>Works over your phone’s hotspot. On the same Wi-Fi it works too: then also type the address below. Once for each phone:</p><p><b>1.</b> On the phone, open Settings, search for <b>Build number</b> and tap it seven times.</p><p><b>2.</b> Search for <b>Wireless debugging</b> and turn it on. If Android asks, tick <b>Always allow</b>. If it won’t turn on, join the phone to any Wi-Fi too; your hotspot can stay on.</p><p><b>3.</b> There, tap <b>Pair device with pairing code</b> and type the code here. Keep that window open on the phone.</p></div><input class="field code" id="w2" inputmode="numeric" maxlength="6" autocomplete="off" placeholder="000000" aria-label="Pairing code"><p class="warning" id="wError" role="alert"></p><details class="tiny"><summary>It doesn’t find the phone</summary><p class="tiny">Type the address shown above the code too.</p><input class="field" id="w1" placeholder="192.168.1.20:37123" autocomplete="off" aria-label="Address and port"></details><div class="stack" style="margin-top:12px">${btn('withCable', 'Use a cable instead', 'Unplug', 'choice')}${N().phone ? btn('installApp', 'Install Sende on the phone again', 'Download', 'choice') : ''}</div>`, 'pairPhone', 'Connect'); $('#w2').focus(); },
    withCable: () => modal('Connect with a cable', `<div class="stack"><p><b>1.</b> In the phone’s Developer options, turn on <b>USB debugging</b>.</p><p><b>2.</b> Join the phone’s hotspot with this computer, plug in the cable, and tap <b>Allow</b> on the phone.</p><p>Sende then moves to the hotspot by itself, and you can take the cable out.</p><p class="tiny">If you see the phone but the mouse does nothing, turn on the second switch there about security settings or simulated input too.</p>${btn('goWireless', 'Check the hotspot connection', 'Wifi', 'choice')}</div>`, 'close', 'Done', ''),
    goWireless: async () => { try { await sende.act('companion', 'wireless'); dialog.close(); say('Works over Wi-Fi. You can take the cable out.'); } catch (e) { say(clean(e.message)); } },
    pairPhone: async () => { const b = dialog.querySelector('.btn.primary'), x = $('#wError'); x.textContent = ''; b.disabled = true; b.textContent = 'Looking…'; try { await sende.act('companion', 'pair', $('#w2').value, $('#w1').value); dialog.close(); say('Connected without a cable'); } catch (e) { if (x.isConnected) { x.textContent = clean(e.message); b.disabled = false; b.textContent = 'Connect'; $('#w2').select(); } else say(clean(e.message)); } },
    /** What's still missing before Zoom can hear the phone. */
    cable: async () => {
      const c = await P('cable'); if (!c) return;
      if (c.installed) return modal('Restart Windows once', '<p>VB-CABLE is installed, and Windows shows it after a restart. Then click <b>Phone as mic</b> again. You won’t have to install it again.</p>', 'close', 'OK', '');
      if (c.ready) return modal('One step for the phone as microphone', '<p>Zoom only accepts microphones that Windows knows. <b>VB-CABLE</b> makes the phone one of them. It’s free, and needed <b>once</b> on this computer.</p><p><b>1.</b> Click <b>Open setup</b>, and <b>Yes</b> when Windows asks.</p><p><b>2.</b> Click <b>Install Driver</b>, and wait for the message that it’s finished.</p><p><b>3.</b> Restart Windows.</p>', 'cableGo', 'Open setup');
      modal('One step for the phone as microphone', '<p>Zoom only accepts microphones that Windows knows. <b>VB-CABLE</b> makes the phone one of them. It’s free, and needed <b>once</b> on this computer.</p><p>Click <b>Open the website</b> and download VB-CABLE for Windows. Then click <b>Phone as mic</b> again, and Sende opens the setup for you.</p><p class="tiny">Its maker doesn’t allow it to be built into other programs.</p>', 'cableSite', 'Open the website');
    },
    cableSite: () => { dialog.close(); P('cablePage'); },
    cableGo: async () => {
      const b = dialog.querySelector('.btn.primary'); b.disabled = true; b.textContent = 'Opening…';
      const r = await P('cableSetup');
      if (r === 'opened') modal('Click Install Driver', '<p>The setup of VB-CABLE is open. Click <b>Install Driver</b> there. When it says it’s finished, restart Windows.</p><p>After that, <b>Phone as mic</b> just works. In Zoom, choose <b>CABLE Output</b> as the microphone.</p>', 'close', 'OK', '');
      else if (r === 'download') names.cable(); else dialog.close();
    },
    micHere: async () => {
      if (N().mic) return P('mic');
      const cable = (await navigator.mediaDevices.enumerateDevices()).find(d => d.kind === 'audiooutput' && /cable input/i.test(d.label));
      if (!cable) return names.cable();
      sound = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive', sinkId: cable.deviceId }); sound.next = 0; await P('mic');
    },
  });

  // The phone's microphone: 16-bit stereo, played into the virtual cable with as little delay as possible.
  let left0 = new Uint8Array(0);
  sende.on('extra', x => {
    if (x.wrong) say('Something went wrong, but Sende keeps running. If it happens again, send a screenshot of this: ' + x.wrong);
    if (x.finger !== undefined) { if (x.finger) say('Touch the fingerprint sensor on your phone. If nothing shows there, tap the Sende notification.'); draw(); }
    if (x.sms) { if (view === 'Messages') { if (open) loadLines(); else load(); } else threads = null; }
    if (x.mic === 'stop') { sound?.close(); sound = null; left0 = new Uint8Array(0); }
    else if (x.mic instanceof Uint8Array && sound) {
      const b = new Uint8Array(left0.length + x.mic.length); b.set(left0); b.set(x.mic, left0.length);
      const n = b.length >> 2; left0 = b.slice(n * 4); if (!n) return;
      const v = new DataView(b.buffer), a = sound.createBuffer(2, n, 48000), l = a.getChannelData(0), r = a.getChannelData(1);
      for (let i = 0; i < n; i++) { l[i] = v.getInt16(i * 4, true) / 32768; r[i] = v.getInt16(i * 4 + 2, true) / 32768; }
      if (sound.next < sound.currentTime + 0.01 || sound.next > sound.currentTime + 0.4) sound.next = sound.currentTime + 0.06;
      const s = sound.createBufferSource(); s.buffer = a; s.connect(sound.destination); s.start(sound.next); sound.next += a.duration;
    }
  });
  document.addEventListener('input', e => { if (e.target.id === 'find') { find = e.target.value; draw(); } if (e.target.id === 'appFind') { appFind = e.target.value; $('#appRows').innerHTML = appList(); } });
  document.addEventListener('change', e => { if (e.target.id === 'ruWhen') $('#ruTimeBox').hidden = e.target.value !== 'time'; if (e.target.id === 'ruThen') $('#ruArgBox').hidden = !['open', 'phrase'].includes(e.target.value); if (e.target.id === 'lens') P('lens', e.target.value); if (e.target.dataset.file) { const f = list[e.target.dataset.file].name; e.target.checked ? picked.add(f) : picked.delete(f); draw(); } });
  document.addEventListener('keydown', e => {
    if (e.key === 'Enter' && e.target.id === 'unlockPin') names.unlock();
    if (e.key === 'Enter' && !e.shiftKey && e.target.id === 'sms' && !e.isComposing) { e.preventDefault(); names.smsSend(); }
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.click2')) { e.preventDefault(); e.target.click(); }
  });
  for (const what of ['error', 'unhandledrejection']) addEventListener(what, e => sende.wrong('window: ' + (e.error?.stack || e.reason?.stack || e.message || e.reason)));
  document.title = 'Sende';
  if (S) { drawn = ''; draw(true); }
}
