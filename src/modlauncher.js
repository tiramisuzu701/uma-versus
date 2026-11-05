(() => {
	if(typeof MODES === 'undefined' || typeof toast === 'undefined' || typeof menuBg === 'undefined') {
		console.warn('MODS: game not loaded yet — wait a moment and try again');
		return;
	}

	// --- IndexedDB для постоянного хранения
	const DB_NAME = 'UmaModsDB';
	function openDB() {
		return new Promise((resolve, reject) => {
			const req = indexedDB.open(DB_NAME, 1);
			req.onupgradeneeded = e => {
				const db = e.target.result;
				if(!db.objectStoreNames.contains('mods')) db.createObjectStore('mods', { keyPath: 'name' });
			};
			req.onsuccess = () => resolve(req.result);
			req.onerror = () => reject(req.error);
		});
	}
	async function saveModToDB(name, meta, code, iconBlob, settings, assets) {
		try {
			const db = await openDB();
			const tx = db.transaction('mods', 'readwrite');
			tx.objectStore('mods').put({ name, meta, code, iconBlob, settings: settings || null, assets: assets || {} });
		} catch(e) { console.error('DB save error:', e); }
	}
	async function deleteModFromDB(name) {
		try {
			const db = await openDB();
			const tx = db.transaction('mods', 'readwrite');
			tx.objectStore('mods').delete(name);
		} catch(e) { console.error('DB delete error:', e); }
	}

	const TAG_DEFS = {
		utils:     { label: 'UTILS',     color: '#2fae5b' },
		gameplay:  { label: 'GAMEPLAY',  color: '#3d7cf2' },
		visual:    { label: 'VISUAL',    color: '#ff4f8b' },
		audio:     { label: 'AUDIO',     color: '#9b7bf0' },
		ui:        { label: 'UI',        color: '#f6a13a' },
		character: { label: 'CHARACTER', color: '#e0442f' },
		stage:     { label: 'STAGE',     color: '#1fb5a3' },
		api:       { label: 'API',       color: '#8a7aa8' },
		misc:      { label: 'MISC',      color: '#7a7a8c' },
	};
	const TAG_ALIASES = {
		utility: 'utils', utilities: 'utils', tool: 'utils', tools: 'utils', qol: 'utils',
		game: 'gameplay', balance: 'gameplay', mechanics: 'gameplay',
		graphics: 'visual', gfx: 'visual', art: 'visual', sprites: 'visual', sprite: 'visual', effects: 'visual', vfx: 'visual',
		sound: 'audio', music: 'audio', sfx: 'audio',
		interface: 'ui', hud: 'ui', menu: 'ui', menus: 'ui',
		char: 'character', chars: 'character', fighter: 'character', fighters: 'character',
		runner: 'character', runners: 'character', umamusume: 'character',
		stage: 'stage', stages: 'stage', arena: 'stage', background: 'stage', map: 'stage', maps: 'stage',
		library: 'api', lib: 'api', framework: 'api', sdk: 'api',
		other: 'misc', random: 'misc', fun: 'misc',
	};
	function normalizeTags(raw) {
		if(!Array.isArray(raw)) return [];
		const out = [], seen = new Set();
		for(const t of raw) {
			if(typeof t !== 'string') continue;
			let id = t.trim().toLowerCase().replace(/\s+/g, '');
			id = TAG_ALIASES[id] || id;
			if(!TAG_DEFS[id]) id = 'misc';
			if(!seen.has(id)) { seen.add(id); out.push(id); }
		}
		return out;
	}

	const BINDS_KEY = 'umavs.modcontrols';
	let modBinds = {}; // { modName: { id: { key, pad } } }
	try { modBinds = JSON.parse(localStorage.getItem(BINDS_KEY) || '{}') || {}; } catch (e) { modBinds = {}; }
	function saveBinds() { try { localStorage.setItem(BINDS_KEY, JSON.stringify(modBinds)); } catch (e) { } }

	function normalizeControls(raw) {
		const arr = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.controls) ? raw.controls : []);
		const out = [], seen = new Set();
		for(const c of arr) {
			if(!c || typeof c.id !== 'string' || !c.id || seen.has(c.id)) continue;
			seen.add(c.id);
			out.push({
				id: c.id,
				label: String(c.label || c.id),
				key: typeof c.key === 'string' && c.key ? c.key : null,
				pad: Number.isInteger(c.pad) && c.pad >= 0 ? c.pad : null
			});
		}
		return out;
	}

	function getBind(modName, id) {
		const m = REG.get(modName);
		const c = m && m.controls.find(x => x.id === id);
		if(!c) return null;
		const o = (modBinds[modName] || {})[id];
		return { key: o && 'key' in o ? o.key : c.key, pad: o && 'pad' in o ? o.pad : c.pad };
	}
	function setBind(modName, id, patch) {
		const o = modBinds[modName] || (modBinds[modName] = {});
		o[id] = Object.assign({}, o[id] || {}, patch);
	}
	const padDown = n => { try { return getPads().some(gp => gp && gp.buttons[n] && gp.buttons[n].pressed); } catch (e) { return false; } };
	const padPrevMod = {};
	function takeBind(modName, id) {
		const b = getBind(modName, id);
		if(!b) return false;
		let hit = false;
		if(b.key) { const i = keyEdges.indexOf(b.key); if(i >= 0) { keyEdges.splice(i, 1); hit = true; } }
		const pk = modName + '\u0000' + id;
		const down = b.pad != null && padDown(b.pad);
		if(down && !padPrevMod[pk]) hit = true;
		padPrevMod[pk] = down;
		return hit;
	}
	function heldBind(modName, id) {
		const b = getBind(modName, id);
		return !!b && ((b.key && keys.has(b.key)) || (b.pad != null && padDown(b.pad)));
	}

	// --- Реестр модов
	const REG = window.__mods = window.__mods || { list: [] };

	// Какие моды были включены — чтобы поднимать их заново при следующем запуске
	const ENABLED_KEY = 'umavs.modsenabled';
	const MAX_ASSET_BYTES = 96 * 1024 * 1024;
	let dbLoaded = false;
	function saveEnabled() {
		if(!dbLoaded) return;
		try { localStorage.setItem(ENABLED_KEY, JSON.stringify(REG.list.filter(m => m.enabled).map(m => m.name))); } catch (e) { }
	}
	function loadEnabled() {
		try { const a = JSON.parse(localStorage.getItem(ENABLED_KEY) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; }
	}

	// --- Ассеты мода (всё, что лежит в zip кроме mod.js / metadata.json): api.assets
	const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
		mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', m4a: 'audio/mp4', json: 'application/json', txt: 'text/plain', js: 'text/javascript' };
	const mimeOf = p => MIME[String(p).split('.').pop().toLowerCase()] || 'application/octet-stream';

	function makeAssets(modName, map) {
		map = map || {};
		const urls = {}, imgs = {};
		const norm = p => String(p == null ? '' : p).replace(/\\/g, '/').replace(/^\.?\/+/, '');
		const find = p => {
			p = norm(p);
			if(Object.prototype.hasOwnProperty.call(map, p)) return p;
			const lo = p.toLowerCase();
			return Object.keys(map).find(k => k.toLowerCase() === lo) || null;
		};
		const need = p => { const k = find(p); if(!k) throw new Error('asset not found in mod "' + modName + '": ' + p); return k; };
		const a = {
			has: p => !!find(p),
			list: prefix => Object.keys(map).filter(k => !prefix || k.toLowerCase().startsWith(norm(prefix).toLowerCase())),
			blob: p => map[need(p)],
			url: p => { const k = need(p); return urls[k] || (urls[k] = URL.createObjectURL(map[k])); },
			image: p => { const k = need(p); return imgs[k] || (imgs[k] = loadImage(a.url(k))); },
			text: p => map[need(p)].text(),
			json: async p => JSON.parse(await map[need(p)].text()),
			_revoke() { for(const k in urls) { try { URL.revokeObjectURL(urls[k]); } catch (e) { } delete urls[k]; } for(const k in imgs) delete imgs[k]; }
		};
		return a;
	}

	// --- api, который получает мод в onEnable(api). Всё, что мод регистрирует через api.*, снимается само при выключении.
	function makeModApi(name, assets) {
		const offs = [], mine = new Set();
		let alive = true;   // после выключения этот api «мёртв»: всё, что в него ещё придёт (позднее async-регистрации), откатывается
		const track = off => {
			if(typeof off !== 'function') return off;
			if(alive) offs.push(off); else try { off(); } catch (e) { }
			return off;
		};
		return {
			name, assets, track,
			binding: id => getBind(name, id), take: id => takeBind(name, id), held: id => heldBind(name, id),
			storage: storage(name),
			hook: (fn, wrapper) => track(hook(fn, wrapper)),
			on: (ev, fn) => track(onEvent(ev, fn)),
			modifyDamage: fn => track(modifyDamage(fn)),
			overrideInput: (side, fn) => track(overrideInput(side, fn)),
			addHud: fn => track(addHud(fn)),
			addPauseItem: def => track(addPauseItem(def)),
			addDifficulty(def) { const d = addDifficulty(def); track(() => d.remove()); return d; },
			async addCharacter(def) {
				if(!alive) throw new Error('mod "' + name + '" is disabled');
				const h = await addCharacter(def, { mod: name, assets });
				if(!alive) { removeCharacter(h.id); throw new Error('mod "' + name + '" was disabled while "' + h.id + '" was loading'); }
				mine.add(h.id);
				track(() => { mine.delete(h.id); removeCharacter(h.id); });
				return h;
			},
			_busy: () => [...mine].some(charInUse),
			_cleanup() { alive = false; mine.clear(); for(const f of offs.splice(0).reverse()) try { f(); } catch (e) { console.error('[UmaAPI] cleanup (' + name + '):', e); } }
		};
	}

	function disableMod(m) {
		if(m.enabled && m.onDisable) try { m.onDisable(m.api); } catch (e) { console.error('[mods] onDisable (' + m.name + '):', e); }
		m.api._cleanup();
		m.enabled = false;
	}
	function disposeMod(m) {
		disableMod(m);
		m.assets._revoke();
		if(m.iconImg && m.iconImg.src.startsWith('blob:')) URL.revokeObjectURL(m.iconImg.src);
	}

	Object.assign(REG, {
		add(mod) {
			if(!mod || typeof mod.name !== 'string' || !mod.name) throw new Error('mod.name is required');
			const name = mod.name;
			const assets = makeAssets(name, mod.assets);
			const m = { name, desc: mod.desc || '', author: mod.author || '', version: mod.version || '',
				tags: normalizeTags(mod.tags),
				iconImg: mod.iconImg || null, enabled: false, onEnable: mod.onEnable, onDisable: mod.onDisable,
				controls: normalizeControls(mod.settings), assets };
			m.api = makeModApi(name, assets);

			const existing = REG.list.findIndex(x => x.name === mod.name);
			if(existing >= 0) {
				disposeMod(REG.list[existing]);
				REG.list[existing] = m;
			} else {
				REG.list.push(m);
			}
			return m;
		},
		removeByName(name) {
			const i = REG.list.findIndex(m => m.name === name);
			if(i >= 0) {
				const m = REG.list[i];
				disposeMod(m);
				REG.list.splice(i, 1);
			}
			deleteModFromDB(name);
			saveEnabled();
		},
		get(name) { return REG.list.find(m => m.name === name); },
		enable(nameOrMod) {
			const m = typeof nameOrMod === 'string' ? REG.get(nameOrMod) : nameOrMod;
			if(!m) return Promise.resolve(false);
			if(m.enabled) return m.ready || Promise.resolve(true);
			const ok = enableMod(m, true);
			saveEnabled();
			return ok ? m.ready : Promise.resolve(false);
		},
		disable(nameOrMod) {
			const m = typeof nameOrMod === 'string' ? REG.get(nameOrMod) : nameOrMod;
			if(!m || !m.enabled || m.api._busy()) return false;
			disableMod(m);
			saveEnabled();
			return true;
		},
		binding: getBind,
		take: takeBind,
		held: heldBind,
		clear() {
			for(const m of REG.list) disposeMod(m);
			REG.list.length = 0;
			openDB().then(db => {
				const tx = db.transaction('mods', 'readwrite');
				tx.objectStore('mods').clear();
			});
			saveEnabled();
		}
	});
	window.mods = REG;

	// --- Разбор кода мода (eval)
	function evaluateMod(code) {
		let modExports = {};
		const grabGlobals = () => {
			if(typeof window.onEnable === 'function') modExports.onEnable = window.onEnable;
			if(typeof window.onDisable === 'function') modExports.onDisable = window.onDisable;
			delete window.onEnable; delete window.onDisable;
		};

		// IIFE / return object
		try {
			const evalFn = new Function('return (\n' + code.replace(/;\s*$/, '') + '\n);');
			const res = evalFn();
			if(res && typeof res === 'object') {
				if(typeof res.onEnable === 'function') modExports.onEnable = res.onEnable;
				if(typeof res.onDisable === 'function') modExports.onDisable = res.onDisable;
				if(modExports.onEnable || modExports.onDisable) return modExports;
			}
		} catch (e) {}

		// Raw code / function declarations
		try {
			const evalFn = new Function(`
				try { ${code} } catch (e) { console.error('Mod execution error:', e); }
				if(typeof onEnable !== 'undefined') window.__temp_onEnable = onEnable;
				if(typeof onDisable !== 'undefined') window.__temp_onDisable = onDisable;
			`);
			evalFn();
			if(typeof window.__temp_onEnable === 'function') modExports.onEnable = window.__temp_onEnable;
			if(typeof window.__temp_onDisable === 'function') modExports.onDisable = window.__temp_onDisable;
			delete window.__temp_onEnable; delete window.__temp_onDisable;
		} catch (e) {}
		
		grabGlobals();
		return modExports;
	}

	// --- Загрузка сохраненных модов при старте
	async function loadModsFromDB() {
		try {
			const db = await openDB();
			const tx = db.transaction('mods', 'readonly');
			const req = tx.objectStore('mods').getAll();
			req.onerror = () => { dbLoaded = true; };
			req.onsuccess = () => {
				for(const item of req.result) {
					try {
						const modExports = evaluateMod(item.code);
						let iconImg = null;
						if(item.iconBlob) {
							const url = URL.createObjectURL(item.iconBlob);
							iconImg = new Image();
							iconImg.src = url;
						}
						REG.add({
							name: item.meta.name || item.name,
							desc: item.meta.description || '',
							author: item.meta.author || '',
							version: item.meta.version || '',
							tags: item.meta.tags,
							iconImg: iconImg,
							settings: item.settings || null,
							assets: item.assets || {},
							onEnable: modExports.onEnable,
							onDisable: modExports.onDisable
						});
					} catch(e) { console.error('MODS: failed to load "' + (item && item.name) + '":', e); }
				}
				dbLoaded = true;
				// моды, которые были включены в прошлый раз, включаются сами
				const want = new Set(loadEnabled());
				for(const m of REG.list) if(want.has(m.name) && !m.enabled) enableMod(m, true);
				if(UI.screen === 'mods' && window.__drawModsMenu) window.__drawModsMenu();
			};
		} catch(e) { dbLoaded = true; console.error('DB load error:', e); }
	}

	// --- Пункт в главное меню
	const desc = 'Fan-made extras: runners, stages and mods from the community';
	const mi = MODES.findIndex(m => m[1] === 'mods');
	if(mi < 0) MODES.push(['MODS', 'mods', desc]);
	else MODES[mi][2] = desc;

	if(typeof MENU_SCREENS !== 'undefined' && !MENU_SCREENS.includes('mods')) MENU_SCREENS.push('mods');

	// --- Состояние
	const MS = { idx: 0, del: -1, delT: 0, top: 0, skipT: 0 };
	const mPrev = { pad: { u: false, d: false, H: false, L: false, S: false, start: false } };

	function readPad() {
		try {
			const pads = [padInput(0), padInput(1)];
			return {
				u: pads.some(p => p.o.u), d: pads.some(p => p.o.d),
				H: pads.some(p => p.o.H), L: pads.some(p => p.o.L), S: pads.some(p => p.o.S),
				start: pads.some(p => p.start)
			};
		} catch (e) {
			return { u: false, d: false, H: false, L: false, S: false, start: false };
		}
	}

	function modRowItems() {
		const items = [];
		items.push({ kind: 'import', label: 'Import Mod...', sub: 'Load a .zip or .umamod file' });
		REG.list.forEach(m => items.push({ kind: 'mod', label: m.name, sub: m.author ? `by ${m.author} · v${m.version}` : m.desc, enabled: m.enabled, mod: m, tags: m.tags || [] }));
		items.push({ kind: 'back', label: 'Back', sub: '', enabled: false });
		return items;
	}

	function enableMod(m, silent) {
		const api = m.api = makeModApi(m.name, m.assets);
		try {
			const r = m.onEnable ? m.onEnable(api) : undefined;
			m.enabled = true;
			if(r && typeof r.then === 'function') {
				m.ready = r.then(() => true, () => false);
				r.then(null, e => {
					if(m.api !== api || !m.enabled) return;
					console.warn('mod error:', e);
					m.enabled = false; api._cleanup(); saveEnabled();
					toast('Mod error: ' + ((e && e.message) || e));
					Sfx.play('deny');
				});
			} else m.ready = Promise.resolve(true);
			if(!silent) { Sfx.play('ok'); toast(m.name + ': enabled'); }
			return true;
		} catch (e) {
			console.warn('mod error:', e);
			api._cleanup(); m.enabled = false; m.ready = Promise.resolve(false);
			toast('Mod error: ' + (e.message || e));
			Sfx.play('deny');
			return false;
		}
	}

	function toggleMod(m) {
		if(!m.enabled) enableMod(m, false);
		else {
			if(m.api._busy()) { toast(m.name + ' is in use — leave the match first'); Sfx.play('deny'); return; }
			try { disableMod(m); Sfx.play('ok'); toast(m.name + ': disabled'); }
			catch (e) { console.warn('mod error:', e); toast('Mod error: ' + (e.message || e)); Sfx.play('deny'); }
		}
		saveEnabled();
	}

	// --- Импорт файлов
	async function loadJSZip() {
		if(window.JSZip) return window.JSZip;
		return new Promise((resolve, reject) => {
			const script = document.createElement('script');
			script.src = 'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js';
			script.onload = () => resolve(window.JSZip);
			script.onerror = () => reject(new Error('Failed to load JSZip'));
			document.head.appendChild(script);
		});
	}

	async function importModFile(file) {
		toast('Reading mod: ' + file.name);
		try {
			const jszip = await loadJSZip();
			const zip = await jszip.loadAsync(file);

			const metaFile = zip.file(/(^|\/)metadata\.json$/i)[0];
			const modFile = zip.file(/(^|\/)mod\.js$/i)[0];

			if(!metaFile || !modFile) {
				toast('Invalid mod: missing metadata.json or mod.js');
				Sfx.play('deny');
				return;
			}

			const meta = JSON.parse(await metaFile.async('string'));
			const code = await modFile.async('string');
			const root = modFile.name.slice(0, modFile.name.length - 'mod.js'.length);

			let settings = null;
			const setFile = zip.file(/(^|\/)settings\.json$/i)[0];
			if(setFile) {
				try { settings = JSON.parse(await setFile.async('string')); }
				catch (e) { console.warn('MODS: bad settings.json', e); toast('settings.json is invalid — ignored'); }
			}

			let iconBlob = null;
			let iconImg = null;
			const iconFile = zip.file(/(^|\/)icon\.(png|jpe?g)$/i)[0] || zip.file(/(^|\/)image\.(png|jpe?g)$/i)[0];
			if(iconFile) {
				iconBlob = await iconFile.async('blob');
				const url = URL.createObjectURL(iconBlob);
				iconImg = new Image();
				iconImg.src = url;
			}

			const assets = {};
			let total = 0;
			for(const f of Object.values(zip.files)) {
				if(f.dir || !f.name.startsWith(root) || /(^|\/)(__MACOSX|\.DS_Store)/.test(f.name)) continue;
				const rel = f.name.slice(root.length);
				if(/^(mod\.js|metadata\.json)$/i.test(rel)) continue;
				const b = await f.async('blob');
				total += b.size;
				if(total > MAX_ASSET_BYTES) throw new Error('mod files are larger than ' + (MAX_ASSET_BYTES >> 20) + ' MB');
				assets[rel] = new Blob([b], { type: mimeOf(rel) });
			}

			const modExports = evaluateMod(code);
			const modName = meta.name || meta.title || file.name.replace(/\.[^/.]+$/, '');

			const was = REG.get(modName), wasOn = !!(was && was.enabled);
			REG.removeByName(modName);

			const m = REG.add({
				name: modName,
				desc: meta.description || '',
				author: meta.author || '',
				version: meta.version || '',
				tags: meta.tags,
				iconImg: iconImg,
				settings,
				assets,
				onEnable: modExports.onEnable,
				onDisable: modExports.onDisable
			});

			await saveModToDB(modName, meta, code, iconBlob, settings, assets);
			if(wasOn) enableMod(m, true);
			saveEnabled();

			toast('Mod imported & saved: ' + modName);
			Sfx.play('fanfare');
		} catch (err) {
			console.error(err);
			toast('Import failed: ' + err.message);
			Sfx.play('deny');
		}
	}

	function openModImport() {
		let input = document.getElementById('modFileInput');
		if(!input) {
			input = document.createElement('input');
			input.type = 'file';
			input.id = 'modFileInput';
			input.accept = '.zip,.umamod';
			input.style.display = 'none';
			document.body.appendChild(input);
			input.addEventListener('change', (e) => {
				if(e.target.files.length > 0) importModFile(e.target.files[0]);
				input.value = '';
			});
		}
		input.click();
	}

	// Width (in pixels) that all the tag badges for `tags` will take up.
	function tagBadgesWidth(tags) {
		if(!tags || !tags.length) return 0;
		ctx.save();
		ctx.font = font(11, 900, true);
		let w = 0;
		for(const t of tags) {
			const def = TAG_DEFS[t] || TAG_DEFS.misc;
			w += ctx.measureText(def.label).width + 6 * 2 + 4;
		}
		ctx.restore();
		return w;
	}

	// Draw the tag badges right-aligned so the rightmost one ends exactly at `rightX`.
	function drawTagBadges(tags, rightX, cy) {
		if(!tags || !tags.length) return;
		const fs = 11, px = 6, h = 16, gap = 4;
		ctx.save();
		ctx.font = font(fs, 900, true);
		let x = rightX;
		for(let i = tags.length - 1; i >= 0; i--) {
			const def = TAG_DEFS[tags[i]] || TAG_DEFS.misc;
			const w = ctx.measureText(def.label).width + px * 2;
			x -= w;
			rrect(x, cy - h / 2, w, h, h / 2, def.color);
			label(def.label, x + w / 2, cy + 1, fs, '#fff', 'center', 900, true);
			x -= gap;
		}
		ctx.restore();
	}

	// Shorten `s` with an ellipsis so it fits inside `maxW` using the same font as `label(...)`.
	function truncateText(s, size, weight, italic, maxW) {
		ctx.save();
		ctx.font = font(size, weight, italic);
		if(maxW <= 0) { ctx.restore(); return ''; }
		if(ctx.measureText(s).width <= maxW) { ctx.restore(); return s; }
		let lo = 0, hi = s.length;
		while(lo < hi) {
			const mid = (lo + hi + 1) >> 1;
			if(ctx.measureText(s.slice(0, mid) + '…').width <= maxW) lo = mid;
			else hi = mid - 1;
		}
		ctx.restore();
		return s.slice(0, lo) + '…';
	}

	// --- Отрисовка меню
	window.__drawModsMenu = function() {
		menuBg(0.82);
		topBar('MODS', `${REG.list.length} loaded · build ${BUILD}`);

		const rowH = 46, vis = Math.floor((HGT - 66 - 40) / rowH);
		const items = modRowItems();
		if(MS.delT > 0 && --MS.delT === 0) MS.del = -1;
		MS.idx = Math.max(0, Math.min(MS.idx, items.length - 1));
		MS.top = Math.max(0, Math.min(MS.top, MS.idx, Math.max(0, items.length - vis)));
		if(MS.idx >= MS.top + vis) MS.top = MS.idx - vis + 1;

		items.slice(MS.top, MS.top + vis).forEach((it, k) => {
			const i = MS.top + k, y = 66 + k * rowH, s = i === MS.idx, ask = MS.del === i;
			rowSlant(60 + (s ? 10 : 0), y, 800, 38, 12, s, 'rgba(34,17,60,.85)');
			
			if(it.kind === 'back') {
				gateTag(0, 72 + (s ? 10 : 0), y + 6, 26);
				label('Back', 110 + (s ? 10 : 0), y + 20, 19, s ? PAL.ink : '#fff', 'left', 800, true);
			} else if(it.kind === 'import') {
				gateTag(7, 72 + (s ? 10 : 0), y + 6, 26);
				label('Import Mod...', 110 + (s ? 10 : 0), y + 13, 19, s ? PAL.ink : '#fff', 'left', 800, true);
				label(it.sub, 110 + (s ? 10 : 0), y + 29, 12.5, s ? '#5e4c80' : PAL.dim, 'left', 600);
			} else if(it.kind === 'mod') {
				// Иконка 1:1
				const hasIcon = it.mod.iconImg && it.mod.iconImg.complete && it.mod.iconImg.naturalWidth > 0;
				if(hasIcon) {
					ctx.save();
					ctx.beginPath();
					if(ctx.roundRect) ctx.roundRect(72 + (s ? 10 : 0), y + 6, 26, 26, 4);
					else ctx.rect(72 + (s ? 10 : 0), y + 6, 26, 26);
					ctx.clip();
					ctx.drawImage(it.mod.iconImg, 72 + (s ? 10 : 0), y + 6, 26, 26);
					ctx.restore();
					if(it.enabled) {
						ctx.fillStyle = PAL.turf;
						ctx.beginPath();
						ctx.arc(72 + (s ? 10 : 0) + 26, y + 6, 7, 0, Math.PI*2);
						ctx.fill();
						ctx.fillStyle = '#fff';
						ctx.font = 'bold 10px sans-serif';
						ctx.textAlign = 'center';
						ctx.textBaseline = 'middle';
						ctx.fillText('✓', 72 + (s ? 10 : 0) + 26, y + 7);
					}
				} else {
					rrect(72 + (s ? 10 : 0), y + 6, 26, 26, 4, it.enabled ? PAL.turf : 'rgba(255,255,255,.12)');
					if(it.enabled) label('✓', 85 + (s ? 10 : 0), y + 19, 20, '#fff', 'center', 900);
				}
				
				const main = ask ? 'Press X again to delete' : it.label;
				const nameX = 110 + (s ? 10 : 0);
				const tagRight = 850 + (s ? 10 : 0);
				const tags = ask ? [] : (it.tags || []);
				const tagsW = tagBadgesWidth(tags);
				const nameMaxW = tagRight - tagsW - nameX - (tagsW > 0 ? 8 : 0);
				label(truncateText(main, 19, 800, true, nameMaxW), nameX, y + (it.sub ? 13 : 20), 19, ask ? PAL.p2 : s ? PAL.ink : '#fff', 'left', 800, true);
				if(it.sub) {
					const subMaxW = tagRight - tagsW - nameX - (tagsW > 0 ? 8 : 0);
					label(truncateText(ask ? it.label : it.sub, 12.5, 600, false, subMaxW), nameX, y + 29, 12.5, s ? '#5e4c80' : PAL.dim, 'left', 600);
				}
				if(tags.length) drawTagBadges(tags, tagRight, y + 19);
			}
		});
		
		if(MS.top > 0) label('▲ more', 860, 56, 13, PAL.dim, 'right', 700, true);
		if(MS.top + vis < items.length) label('▼ more', 860, HGT - 36, 13, PAL.dim, 'right', 700, true);

		hintBar('↑ ↓ select    ·    Enter / F enable or disable    ·    X / Delete remove    ·    Esc / H back');
	};

	if(!window.__modsRenderHooked) {
		window.__modsRenderHooked = true;
		const origRender = window.renderScreen;
		window.renderScreen = function() {
			if(UI.screen === 'mods') { window.__drawModsMenu(); return; }
			return origRender.apply(this, arguments);
		};
	}

	if(!window.__originalTick) window.__originalTick = window.tick;

	function handleModsInput(edges) {
		if(MS.skipT > 0) { MS.skipT--; return; }

		const curPad = readPad();
		const pe = k => curPad[k] && !mPrev.pad[k];
		mPrev.pad = curPad;

		const up   = edges.includes('ArrowUp')   || edges.includes('KeyW') || pe('u');
		const down = edges.includes('ArrowDown') || edges.includes('KeyS') || pe('d');
		const conf = edges.includes('Enter') || edges.includes('Space') || edges.includes('KeyF') || pe('L') || pe('S');
		const back = edges.includes('Escape') || edges.includes('Backspace') || edges.includes('KeyH') || pe('H') || pe('start');
		const del  = edges.includes('KeyX') || edges.includes('Delete');

		const items = modRowItems();
		MS.idx = Math.max(0, Math.min(MS.idx, items.length - 1));

		if(up)   { MS.idx = (MS.idx + items.length - 1) % items.length; MS.del = -1; Sfx.play('menu'); }
		if(down) { MS.idx = (MS.idx + 1) % items.length; MS.del = -1; Sfx.play('menu'); }

		const cur = items[MS.idx];
		if(!cur) return;

		if(cur.kind === 'import' && conf) {
			openModImport();
			Sfx.play('ok');
		} else if(cur.kind === 'mod' && del) {
			if(MS.del !== MS.idx) { MS.del = MS.idx; MS.delT = 180; Sfx.play('menu'); }
			else {
				REG.removeByName(cur.mod.name);
				MS.del = -1;
				MS.idx = Math.min(MS.idx, modRowItems().length - 1);
				toast('Mod removed'); Sfx.play('back');
			}
		} else if(conf) {
			if(cur.kind === 'back') { UI.screen = 'mode'; Sfx.play('back'); }
			else if(cur.kind === 'mod') { toggleMod(cur.mod); MS.del = -1; }
		} else if(back) {
			UI.screen = 'mode'; Sfx.play('back');
		}
	}

	window.tick = function() {
		frameNo++;
		const edges = keyEdges.slice();
		const s0 = UI.screen;
		diffPreTick();
		window.__originalTick.apply(this, arguments);
		diffPostTick(s0);

		if(s0 === 'mode' && UI.screen === 'select' && UI.pendingMode === 'mods') {
			UI.screen = 'mods';
			UI.pendingMode = null;
			UI.selDone = [false, false];
			MS.idx = 0; MS.del = -1; MS.delT = 0; MS.top = 0;
			MS.skipT = 3;
			mPrev.pad = readPad();
			Sfx.play('ok');
			return;
		}

		if(UI.screen === 'mods') handleModsInput(edges);
	};

	// =====================================================================================
	// UmaAPI — API для модов (документация: UmaAPI.md)
	// =====================================================================================
	const API_VERSION = '1.2.0';
	const BASE_LEVELS = 4;
	const DIFFS = window.__umaDiffs = window.__umaDiffs || [];
	const MADE = window.__umaMade = window.__umaMade || new WeakSet();
	const LISTENERS = {};
	let curDiff = null, frameNo = 0;

	const maxLevel = () => BASE_LEVELS + DIFFS.length;
	const levelOf = d => { const i = DIFFS.indexOf(d); return i < 0 ? 0 : BASE_LEVELS + 1 + i; };
	const diffAt = lv => (lv > BASE_LEVELS ? DIFFS[lv - BASE_LEVELS - 1] || null : null);
	const safe = (tag, fn) => { try { return fn(); } catch (e) { console.error('[UmaAPI] ' + tag + ':', e); } };
	function emit(ev, data) { for(const fn of (LISTENERS[ev] || []).slice()) safe('on(' + ev + ')', () => fn(data)); }
	function onEvent(event, fn) {
		if(typeof fn !== 'function') throw new TypeError('UmaAPI.on: callback must be a function');
		(LISTENERS[event] = LISTENERS[event] || []).push(fn);
		return () => { const a = LISTENERS[event] || []; const i = a.indexOf(fn); if(i >= 0) a.splice(i, 1); };
	}

	function syncCpuNames() {
		CPU_NAMES.length = BASE_LEVELS + 1;
		for(const d of DIFFS) CPU_NAMES.push(d.name);
		if(cpuLevel > maxLevel()) cpuLevel = 2;
	}

	function createDifficulty(def) {
		if(!def || typeof def !== 'object') throw new TypeError('UmaAPI.createDifficulty: pass an object');
		const id = String(def.id || '').trim();
		if(!id) throw new Error('UmaAPI.createDifficulty: "id" is required');
		for(const k of ['ai', 'onMatchStart', 'onMatchEnd']) {
			if(def[k] != null && typeof def[k] !== 'function') throw new TypeError('UmaAPI.createDifficulty: "' + k + '" must be a function');
		}
		if(def.opponent != null && typeof def.opponent !== 'string') throw new TypeError('UmaAPI.createDifficulty: "opponent" must be a runner id like "at"');
		const d = {
			id,
			name: String(def.name || id).slice(0, 16),
			opponent: def.opponent || null,
			opponentPalette: def.opponentPalette | 0,
			ai: def.ai || null,
			onMatchStart: def.onMatchStart || null,
			onMatchEnd: def.onMatchEnd || null,
			get level() { return levelOf(d); },
			get registered() { return DIFFS.includes(d); },
			remove() { return removeDifficulty(id); }
		};
		MADE.add(d);
		return d;
	}
	function addDifficulty(defOrDifficulty) {
		const d = MADE.has(defOrDifficulty) ? defOrDifficulty : createDifficulty(defOrDifficulty);
		const i = DIFFS.findIndex(x => x.id === d.id);
		if(i >= 0) { if(curDiff === DIFFS[i]) curDiff = null; DIFFS[i] = d; }
		else DIFFS.push(d);
		syncCpuNames();
		return d;
	}
	function removeDifficulty(id) {
		const i = DIFFS.findIndex(x => x.id === id);
		if(i < 0) return false;
		const lv = BASE_LEVELS + 1 + i, d = DIFFS[i];
		if(curDiff === d) { safe('onMatchEnd', () => d.onMatchEnd && d.onMatchEnd()); curDiff = null; }
		DIFFS.splice(i, 1);
		if(cpuLevel === lv) cpuLevel = 2; else if(cpuLevel > lv) cpuLevel--;
		syncCpuNames();
		return true;
	}

	window.UmaAPI = {
		version: API_VERSION,
		createDifficulty,
		addDifficulty,
		removeDifficulty,
		getBinding: (modName, id) => getBind(modName, id),
		takeBinding: (modName, id) => takeBind(modName, id),
		on: onEvent,
		toast: msg => toast(String(msg))
	};

	// =====================================================================================
	// UmaAPI 1.1 — расширение: хуки, события, состояние, управление, HUD, пауза, хранилище
	// =====================================================================================
	const INPUT_OVERRIDES = window.__umaInputOv = window.__umaInputOv || [];
	const DMG_MODS = window.__umaDmgMods = window.__umaDmgMods || [];
	const HUDS = window.__umaHuds = window.__umaHuds || [];
	const PAUSE_ITEMS = window.__umaPauseItems = window.__umaPauseItems || [];
	const CUSTOM = window.__umaChars = window.__umaChars || {};
	const CHAR_HOOKS = window.__umaCharHooks = window.__umaCharHooks || {};
	const HOOKS = window.__umaHooks = window.__umaHooks || {};
	const isOnline = () => typeof G !== 'undefined' && G.mode === 'online';
	const removerOf = (list, item) => () => { const i = list.indexOf(item); if(i >= 0) list.splice(i, 1); };

	// --- hook(name, wrapper): безопасная подмена любой глобальной функции игры
	function rebuildHook(rec) {
		let f = rec.orig;
		for(const h of rec.list) { const prev = f; f = function(...a) { const self = this; return h.fn.call(self, (...b) => prev.apply(self, b), ...a); }; }
		rec.chain = f;
	}
	function hook(name, fn) {
		if(typeof name !== 'string' || typeof fn !== 'function') throw new TypeError('UmaAPI.hook(name, wrapper): name must be a string, wrapper a function');
		let rec = HOOKS[name];
		if(!rec) {
			const orig = window[name];
			if(typeof orig !== 'function') throw new Error('UmaAPI.hook: "' + name + '" is not a game function');
			rec = HOOKS[name] = { orig, list: [], chain: orig, disp: null };
			rec.disp = function(...a) { return rec.chain.apply(this, a); };
			window[name] = rec.disp;
		}
		const h = { fn };
		rec.list.push(h); rebuildHook(rec);
		return () => {
			const i = rec.list.indexOf(h);
			if(i < 0) return false;
			rec.list.splice(i, 1); rebuildHook(rec);
			if(!rec.list.length && HOOKS[name] === rec) { if(window[name] === rec.disp) window[name] = rec.orig; delete HOOKS[name]; }
			return true;
		};
	}

	// --- внутренние хуки лаунчера (события, урон, HUD, пауза). При повторном запуске лаунчера снимаются и ставятся заново
	if(window.__umaInternalOff) for(const off of window.__umaInternalOff) try { off(); } catch (e) { }
	const internal = window.__umaInternalOff = [];
	let lastPhase = null;
	const hasL = ev => (LISTENERS[ev] || []).length > 0;

	internal.push(hook('step', function(next, ...a) {
		const r = next(...a);
		if(G.p && G.p.length === 2) for(const p of G.p) {
			const h = p && CHAR_HOOKS[p.cid];
			if(h && h.onTick) safeOnce('onTick(' + p.cid + ')', () => h.onTick({ player: p, opponent: G.p[1 - p.side], G, rng: rnd, text: floatText }));
		}
		if(G.resim) return r;
		const ph = G.phase;
		if(ph !== lastPhase) {
			lastPhase = ph;
			if(ph === 'ko') emit('roundEnd', { round: G.round, winner: G.roundWinner, koType: G.koType });
			else if(ph === 'match') emit('matchEnd', { winner: G.p[0].wins > G.p[1].wins ? 0 : G.p[1].wins > G.p[0].wins ? 1 : -1, wins: G.p.map(p => p.wins) });
		}
		if(hasL('frame')) emit('frame', { frame: G.frameCount, phase: ph, mode: G.mode });
		return r;
	}));
	internal.push(hook('startRound', function(next, ...a) {
		const r = next(...a);
		lastPhase = G.phase;
		if(!G.resim) emit('roundStart', { round: G.round, mode: G.mode });
		return r;
	}));
	internal.push(hook('doEvent', function(next, p, ev, ...rest) {
		const h = p && CHAR_HOOKS[p.cid];
		if(h && h.onEvent && safeOnce('onEvent(' + p.cid + ')', () => h.onEvent({ player: p, opponent: G.p[1 - p.side], event: ev, G, rng: rnd, text: floatText })) === true) return;
		return next(p, ev, ...rest);
	}));
	internal.push(hook('dealDamage', function(next, atk, def, dmg, chip) {
		// onDealDamage персонажа: детерминированно (используй ctx.rng), поэтому работает и онлайн
		const ch = atk && CHAR_HOOKS[atk.cid];
		if(ch && ch.onDealDamage) {
			const r = safeOnce('onDealDamage(' + atk.cid + ')', () => ch.onDealDamage({ attacker: atk, defender: def, amount: dmg, chip: !!chip, G, rng: rnd, text: (t, x, y, c, s, l) => floatText(t, x == null ? atk.x : x, y == null ? atk.y - 220 : y, c, s, l) }));
			if(typeof r === 'number' && isFinite(r)) dmg = Math.max(0, Math.round(r));
		}
		if(DMG_MODS.length && !G.resim && G.mode !== 'online') {
			for(const fn of DMG_MODS.slice()) {
				const r = safe('modifyDamage', () => fn({ attacker: atk.side, defender: def.side, amount: dmg, chip: !!chip, G }));
				if(typeof r === 'number' && isFinite(r)) dmg = Math.max(0, Math.round(r));
			}
		}
		const before = def.hp, res = next(atk, def, dmg, chip);
		if(!G.resim && hasL('damage')) emit('damage', { attacker: atk.side, defender: def.side, amount: before - def.hp, requested: dmg, chip: !!chip });
		return res;
	}));
	internal.push(hook('drawHUD', function(next, ...a) {
		const r = next(...a);
		if(HUDS.length) {
			const view = { G, UI, W, H: HGT, PAL, disp, label, rrect, slant };
			for(const h of HUDS.slice()) {
				ctx.save(); baseT();
				try { h.fn(ctx, view); } catch (e) { if(!h.err) { h.err = 1; console.error('[UmaAPI] addHud:', e); } }
				ctx.restore();
			}
		}
		return r;
	}));
	internal.push(hook('pauseItems', function(next, ...a) {
		const items = next(...a);
		if(!PAUSE_ITEMS.length || UI.pauseSub) return items;
		const extra = [];
		for(const it of PAUSE_ITEMS) {
			if(it.modes && !it.modes.includes(G.mode)) continue;
			let text;
			try { text = typeof it.label === 'function' ? it.label() : it.label; } catch (e) { continue; }
			extra.push([String(text), () => safe('addPauseItem', () => it.onSelect && it.onSelect({ G }))]);
		}
		const nav = items.findIndex(x => /^(Character select|Give up this run|Main menu|Back to my room)/.test(x[0]));
		items.splice(nav < 0 ? items.length : nav, 0, ...extra);
		return items;
	}));

	// --- чтение состояния
	const playerView = p => ({
		side: p.side, id: p.cid, name: nameOf(p.cid), palette: p.pal, hp: p.hp, maxHp: p.c.hp, meter: p.meter,
		x: p.x, y: p.y, vx: p.vx, vy: p.vy, facing: p.facing, state: p.state, combo: p.combo, wins: p.wins, airborne: !!p.airborne
	});
	function getState() {
		const inGame = UI.screen === 'game';
		return {
			screen: UI.screen, inMatch: inGame, paused: !!UI.paused,
			mode: inGame ? G.mode : null, phase: inGame ? G.phase : null, round: G.round, timer: G.timer, frame: G.frameCount,
			online: inGame && G.mode === 'online',
			cpuLevel, difficulty: inGame && curDiff ? { id: curDiff.id, name: curDiff.name } : null,
			players: inGame && G.p ? G.p.map(playerView) : []
		};
	}
	const BASE_DIFFS = ['rookie', 'normal', 'hard', 'g1'];
	function getDifficulties() {
		const out = BASE_DIFFS.map((id, i) => ({ id, name: CPU_NAMES[i + 1], level: i + 1, builtin: true, opponent: null }));
		for(const d of DIFFS) out.push({ id: d.id, name: d.name, level: levelOf(d), builtin: false, opponent: d.opponent });
		return out;
	}
	function resolveLevel(v) {
		if(typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= maxLevel()) return v;
		if(typeof v === 'string') { const f = getDifficulties().find(x => x.id === v || x.name === v); if(f) return f.level; }
		return 0;
	}
	function setDifficulty(v) {
		const lv = resolveLevel(v);
		if(!lv) return false;
		cpuLevel = lv; return true;
	}

	// --- управление матчем
	const PLAYER_FIELDS = ['hp', 'meter', 'x', 'y', 'vx', 'vy', 'facing', 'wins'];
	function setPlayer(side, patch) {
		if(side !== 0 && side !== 1) throw new RangeError('UmaAPI.setPlayer: side must be 0 (P1) or 1 (P2)');
		if(!patch || typeof patch !== 'object') throw new TypeError('UmaAPI.setPlayer: patch must be an object');
		for(const k in patch) {
			if(!PLAYER_FIELDS.includes(k)) throw new Error('UmaAPI.setPlayer: unknown field "' + k + '" (allowed: ' + PLAYER_FIELDS.join(', ') + ')');
			if(typeof patch[k] !== 'number' || !isFinite(patch[k])) throw new TypeError('UmaAPI.setPlayer: "' + k + '" must be a finite number');
		}
		if(UI.screen !== 'game' || !G.p || !G.p[side]) return false;
		if(G.mode === 'online') { console.warn('[UmaAPI] setPlayer is disabled in online matches (it would desync)'); return false; }
		const p = G.p[side], clamp = (v, a, b) => Math.max(a, Math.min(b, v));
		if('hp' in patch) { p.hp = clamp(Math.round(patch.hp), G.mode === 'training' ? 1 : 0, p.c.hp); p.dispHp = p.redHp = p.hp; }
		if('meter' in patch) p.meter = clamp(patch.meter, 0, 100);
		if('x' in patch) p.x = clamp(patch.x, 40, STAGE_W - 40);
		if('y' in patch) p.y = Math.min(patch.y, GY);
		if('vx' in patch) p.vx = patch.vx;
		if('vy' in patch) p.vy = patch.vy;
		if('facing' in patch) p.facing = patch.facing < 0 ? -1 : 1;
		if('wins' in patch) p.wins = clamp(Math.round(patch.wins), 0, 2);
		return true;
	}
	function overrideInput(side, fn) {
		if(side !== 0 && side !== 1) throw new RangeError('UmaAPI.overrideInput: side must be 0 (P1) or 1 (P2)');
		if(typeof fn !== 'function') throw new TypeError('UmaAPI.overrideInput: callback must be a function');
		const item = { side, fn }; INPUT_OVERRIDES.push(item);
		return removerOf(INPUT_OVERRIDES, item);
	}
	function modifyDamage(fn) {
		if(typeof fn !== 'function') throw new TypeError('UmaAPI.modifyDamage: callback must be a function');
		DMG_MODS.push(fn);
		return removerOf(DMG_MODS, fn);
	}
	function startMatch(o) {
		o = o || {};
		const mode = o.mode || 'versus';
		if(!['versus', 'cpu', 'training'].includes(mode)) throw new Error('UmaAPI.startMatch: mode must be "versus", "cpu" or "training"');
		const i1 = ROSTER.indexOf(o.p1), i2 = ROSTER.indexOf(o.p2);
		if(i1 < 0 || i2 < 0) throw new Error('UmaAPI.startMatch: p1 and p2 must be runner ids (see getCharacters())');
		if((UI.screen === 'game' && G.mode === 'online') || ['online', 'netselect'].includes(UI.screen)) return false;
		let lv = cpuLevel;
		if(mode === 'cpu' && (o.difficulty != null || o.level != null)) {
			lv = resolveLevel(o.difficulty != null ? o.difficulty : o.level);
			if(!lv) throw new Error('UmaAPI.startMatch: unknown difficulty/level');
		}
		const pal = v => Math.max(0, Math.min(PALETTE_COUNT - 1, v | 0));
		UI.pendingMode = mode; UI.sel = [i1, i2]; UI.pal = [pal(o.pal1), pal(o.pal2)]; UI.selDone = [true, true];
		if(o.stage != null) UI.vsStage = Math.max(0, Math.min(STAGE_LIST.length - 1, o.stage | 0));
		cpuLevel = lv;
		window.beginLocalMatch();
		return true;
	}

	// --- интерфейс
	function addHud(fn) {
		if(typeof fn !== 'function') throw new TypeError('UmaAPI.addHud: callback must be a function');
		const item = { fn }; HUDS.push(item);
		return removerOf(HUDS, item);
	}
	function addPauseItem(def) {
		if(!def || (typeof def.label !== 'string' && typeof def.label !== 'function') || typeof def.onSelect !== 'function') throw new TypeError('UmaAPI.addPauseItem: { label: string|function, onSelect: function, modes?: string[] } is required');
		const item = { label: def.label, onSelect: def.onSelect, modes: Array.isArray(def.modes) ? def.modes : null };
		PAUSE_ITEMS.push(item);
		return removerOf(PAUSE_ITEMS, item);
	}

	// --- данные
	function storage(modName) {
		if(typeof modName !== 'string' || !modName) throw new TypeError('UmaAPI.storage: mod name is required');
		const key = 'umavs.modstore.' + modName;
		const read = () => { try { return JSON.parse(localStorage.getItem(key) || '{}') || {}; } catch (e) { return {}; } };
		const write = o => { try { localStorage.setItem(key, JSON.stringify(o)); } catch (e) { } };
		return {
			get(k, def) { const o = read(); return k in o ? o[k] : def; },
			set(k, v) { const o = read(); if(v === undefined) delete o[k]; else o[k] = v; write(o); return v; },
			remove(k) { const o = read(); delete o[k]; write(o); },
			all() { return read(); },
			clear() { write({}); }
		};
	}
	const getCharacters = () => ROSTER.map(id => ({ id, name: nameOf(id), short: CHARS[id].short, archetype: CHARS[id].arch, hp: CHARS[id].hp, color: CHARS[id].color, custom: !!CUSTOM[id], mod: CUSTOM[id] ? CUSTOM[id].mod : null }));
	const getStages = () => STAGE_LIST.map((s, i) => ({ index: i, id: s.id, name: s.name }));
	const getMods = () => REG.list.map(m => ({ name: m.name, version: m.version, author: m.author, description: m.desc, tags: m.tags || [], enabled: m.enabled, hasControls: m.controls.length > 0 }));

	Object.assign(window.UmaAPI, {
		hook, modifyDamage, getState, setPlayer, overrideInput, startMatch,
		getDifficulties, setDifficulty, addHud, addPauseItem, storage, getCharacters, getStages, getMods
	});


	// =====================================================================================
	// UmaAPI 1.2 — персонажи: addCharacter / removeCharacter, хуки персонажей, ассеты модов
	// =====================================================================================
	const ID_RE = /^[a-z][a-z0-9_]{1,15}$/;
	const isImg = v => !!v && ((typeof HTMLImageElement !== 'undefined' && v instanceof HTMLImageElement) ||
		(typeof HTMLCanvasElement !== 'undefined' && v instanceof HTMLCanvasElement) ||
		(typeof ImageBitmap !== 'undefined' && v instanceof ImageBitmap));
	const ERRS = {};
	function safeOnce(key, fn) {
		try { return fn(); } catch (e) { if(!ERRS[key]) { ERRS[key] = 1; console.error('[UmaAPI] ' + key + ':', e); } }
	}
	const floatText = (text, x, y, color, size, life) => addText(String(text), x, y, color || '#ffffff', size || 24, life || 50);

	function deepClone(v, seen) {
		if(v === null || typeof v !== 'object') return v;
		seen = seen || new Map();
		if(seen.has(v)) return seen.get(v);
		if(Array.isArray(v)) { const a = []; seen.set(v, a); for(const x of v) a.push(deepClone(x, seen)); return a; }
		const pr = Object.getPrototypeOf(v);
		if(pr !== Object.prototype && pr !== null) return v;
		const o = {}; seen.set(v, o);
		for(const k of Object.keys(v)) o[k] = deepClone(v[k], seen);
		return o;
	}

	function loadImage(src) {
		return new Promise((resolve, reject) => {
			const i = new Image(), t = setTimeout(() => reject(new Error('Timed out loading ' + String(src).slice(0, 80))), 30000);
			i.crossOrigin = 'anonymous';
			i.onload = () => { clearTimeout(t); resolve(i); };
			i.onerror = () => { clearTimeout(t); reject(new Error("Couldn't load image: " + String(src).slice(0, 80))); };
			i.src = src;
		});
	}
	async function toImage(src, assets, what) {
		if(src && typeof src.then === 'function') src = await src;
		if(isImg(src)) { if(src.complete === false && src.decode) await src.decode(); return src; }
		if(typeof src === 'string' && src) return assets && assets.has(src) ? assets.image(src) : loadImage(src);
		throw new TypeError('UmaAPI.addCharacter: sprites.' + what + ' must be an image, a canvas, a mod asset path or a URL');
	}

	// то же, что игра делает со своими ходами при старте
	function finalizeMove(k, m) {
		m.id = k;
		m.total = m.seq.reduce((a, s) => a + s[1], 0);
		m.first = m.hits ? Math.min(...m.hits.map(h => h.f[0])) : (m.grab ? m.grab[0] : 999);
		m.lastActive = Math.max(0, ...(m.hits || []).map(h => h.f[1]), m.grab ? m.grab[1] : 0, m.counter ? m.counter.f[1] : 0,
			m.reflect ? m.reflect.f[1] : 0, ...Object.keys(m.ev || {}).map(Number));
		if(m.air || (m.kind === 'super' && m.cine)) m.lastActive = 999;
		if(!m.str) m.str = m.kind === 'special' ? 4 : m.kind === 'super' ? 5 : 0;
		if(m.pup) m.pup.total = m.pup.seq.reduce((a, s) => a + s[1], 0);
	}
	function refreshFx(c) {
		const fx = c.look.fx || {};
		for(const [k, m] of Object.entries(c.moves)) {
			const b = m.exOf || m.varOf || m.followOf || null;
			m.fxAll = [...(typeof autoFx === 'function' ? autoFx(m) : []), ...(fx[k] || fx[b] || [])];
		}
	}

	function checkAnims(anims, cols, rows) {
		if(!anims || typeof anims !== 'object') throw new TypeError('UmaAPI.addCharacter: sprites.anims must be an object like { "100": [firstFrame, count] }');
		if(!anims['800']) throw new Error('UmaAPI.addCharacter: sprites.anims needs the "800" animation (it is used for the select-screen face)');
		const cells = cols * rows;
		for(const [k, v] of Object.entries(anims)) {
			if(!Array.isArray(v) || v.length < 2 || !Number.isInteger(v[0]) || !Number.isInteger(v[1]) || v[0] < 0 || v[1] < 1)
				throw new TypeError('UmaAPI.addCharacter: anims["' + k + '"] must be [firstFrame, count]');
			if(v[0] + v[1] > cells) console.warn('[UmaAPI] anims["' + k + '"] runs past the end of the sprite sheet (' + cells + ' cells)');
		}
	}

	// Все таблицы игры, в которых есть записи по id персонажа
	const charTables = () => {
		const t = {};
		const put = (n, v) => { if(v) t[n] = v; };
		put('CHARS', typeof CHARS !== 'undefined' && CHARS); put('SPR', typeof SPR !== 'undefined' && SPR);
		put('SKIN', typeof SKIN !== 'undefined' && SKIN); put('SKIN_SET', typeof SKIN_SET !== 'undefined' && SKIN_SET);
		put('RATING', typeof RATING !== 'undefined' && RATING); put('RIVAL', typeof RIVAL !== 'undefined' && RIVAL);
		put('LINES', typeof LINES !== 'undefined' && LINES); put('ENDINGS', typeof ENDINGS !== 'undefined' && ENDINGS);
		put('RIVAL_LINE', typeof RIVAL_LINE !== 'undefined' && RIVAL_LINE); put('TRIAL_EXTRA', typeof TRIAL_EXTRA !== 'undefined' && TRIAL_EXTRA);
		put('DISPLAY', typeof DISPLAY !== 'undefined' && DISPLAY); put('PREF', typeof PREF !== 'undefined' && PREF);
		put('INVINCIBLE_DP', typeof INVINCIBLE_DP !== 'undefined' && INVINCIBLE_DP); put('COMBO_RANGE', typeof COMBO_RANGE !== 'undefined' && COMBO_RANGE);
		return t;
	};
	const rosterSnap = () => ({ sel: (UI.sel || []).map(i => ROSTER[i]), moves: ROSTER[UI.movesChar], tm: typeof TM !== 'undefined' ? ROSTER[TM.char] : undefined });
	function rosterRemap(s) {
		const ix = id => Math.max(0, ROSTER.indexOf(id));
		if(UI.sel) UI.sel = UI.sel.map((v, k) => s.sel[k] === undefined ? Math.min(v, ROSTER.length) : ix(s.sel[k]));
		if(s.moves !== undefined) UI.movesChar = ix(s.moves);
		if(s.tm !== undefined && typeof TM !== 'undefined') TM.char = ix(s.tm);
		if(typeof THEME_IDS !== 'undefined' && UI.musicIdx >= THEME_IDS.length) UI.musicIdx = 0;
	}
	function charInUse(id) {
		if(!['game', 'replay', 'spectate', 'vs', 'arcvs'].includes(UI.screen)) return false;
		return !!(G.p && G.p.some(p => p && p.cid === id));
	}

	function forceRemoveChar(id) {
		const snap = rosterSnap();
		for(const t of Object.values(charTables())) delete t[id];
		if(typeof FACES !== 'undefined') for(const k of Object.keys(FACES)) if(k.startsWith(id + '.')) delete FACES[k];
		if(typeof PAL_FN !== 'undefined') for(const k of Object.keys(PAL_FN)) if(k.startsWith(id + '.')) delete PAL_FN[k];
		if(typeof Music !== 'undefined') {
			const el = Music.els && Music.els[id];
			if(el) { try { el.pause(); } catch (e) { } delete Music.els[id]; delete Music.gain[id]; delete Music.target[id]; delete Music.rate[id]; }
			if(Music.cur === id) Music.cur = null;
			if(Music.urls) delete Music.urls[id];
		}
		let i = ROSTER.indexOf(id); while(i >= 0) { ROSTER.splice(i, 1); i = ROSTER.indexOf(id); }
		if(typeof THEME_IDS !== 'undefined') { i = THEME_IDS.indexOf(id); while(i >= 0) { THEME_IDS.splice(i, 1); i = THEME_IDS.indexOf(id); } }
		delete CHAR_HOOKS[id];
		delete CUSTOM[id];
		if(typeof RIVAL !== 'undefined') for(const o of Object.values(CUSTOM)) if(RIVAL[o.id] === id) RIVAL[o.id] = o.base;
		rosterRemap(snap);
		emit('characterRemoved', { id });
	}
	function removeCharacter(id) {
		id = String(id);
		if(!CUSTOM[id]) return false;
		if(charInUse(id)) { console.warn('[UmaAPI] removeCharacter: "' + id + '" is in the current match'); return false; }
		forceRemoveChar(id);
		return true;
	}

	const pickNum = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);
	const titleCase = s => String(s).toLowerCase().replace(/\b\w/g, c => c.toUpperCase());

	// Собирает всё заранее (ошибка = ничего не изменилось) и только потом вносит в игру
	function registerCharacter(id, base, def, spr, ctx) {
		const P = def.char || {};
		if(typeof P !== 'object') throw new TypeError('UmaAPI.addCharacter: "char" must be an object');
		for(const k of ['hp', 'walk', 'back', 'dash', 'jumpV', 'jumpX', 'grav', 'dmgMul'])
			if(k in P && !(typeof P[k] === 'number' && isFinite(P[k]))) throw new TypeError('UmaAPI.addCharacter: char.' + k + ' must be a finite number');

		// 1. данные бойца: глубокая копия базового + изменения
		const c = deepClone(CHARS[base]);
		for(const k of Object.keys(P)) if(k !== 'look' && k !== 'moves' && k !== 'combos') c[k] = deepClone(P[k]);
		c.name = String(P.name || id.toUpperCase());
		c.short = String(P.short || id.slice(0, 4).toUpperCase());
		c.arch = String(P.arch || 'CUSTOM');
		if(P.look) c.look = { ...c.look, ...deepClone(P.look) };
		if(P.combos) c.combos = deepClone(P.combos);

		let touched = null;
		if(typeof P.moves === 'function') {
			const r = P.moves(c.moves, c);
			if(r && typeof r === 'object') c.moves = r;
			touched = Object.keys(c.moves);
		} else if(P.moves) {
			touched = [];
			for(const [k, patch] of Object.entries(P.moves)) {
				if(!c.moves[k]) throw new Error('UmaAPI.addCharacter: char.moves has no move "' + k + '" (base runner "' + base + '")');
				Object.assign(c.moves[k], deepClone(patch)); touched.push(k);
			}
		}
		// тонт зависит от спрайтов этого бойца
		const tn = Math.max(1, anims_len(spr.anims, c.look.taunt));
		const seq = []; let tt = 0;
		while(tt < 48) for(let i = 0; i < tn && tt < 48; i++) { seq.push([i, 6]); tt += 6; }
		seq.push([tn - 1, 10]);
		c.moves.taunt = { kind: 'taunt', name: 'Taunt', anim: c.look.taunt, seq, ev: { 30: 'taunt' } };
		finalizeMove('taunt', c.moves.taunt);
		for(const k of (touched || [])) if(c.moves[k]) finalizeMove(k, c.moves[k]);
		if(touched || (P.look && P.look.fx)) refreshFx(c); else c.moves.taunt.fxAll = [...((c.look.fx || {}).taunt || [])];

		// 2. спрайты
		const sp = { img: spr.left, white: whiteOf(spr.left), imgR: spr.right, whiteR: whiteOf(spr.right), anims: spr.anims, cols: spr.cols };
		sp.pal = { 0: { img: spr.left, imgR: spr.right } };
		sp._real = true; sp._custom = true;

		// 3. остальные таблицы
		let rating = def.rating == null ? [3, 3, 3, 3] : def.rating;
		if(!Array.isArray(rating) || rating.length !== 4) throw new TypeError('UmaAPI.addCharacter: rating must be 4 numbers from 1 to 5');
		rating = rating.map(v => Math.max(1, Math.min(5, Math.round(pickNum(v, 3)))));
		const skin = Array.isArray(def.skin) ? def.skin.map(String) : ((typeof SKIN !== 'undefined' && SKIN[typeof def.skin === 'string' ? def.skin : base]) || []).slice();
		let rival = def.rival || base;
		if(!CHARS[rival] || rival === id) rival = base;
		const nm = titleCase(c.name);
		const L = def.lines || {};
		const strs = (a, d) => (Array.isArray(a) && a.length ? a.map(String) : d);
		const intro = strs(L.intro, ['Let\u2019s have a fair race!', 'I won\u2019t hold back.']);
		while(intro.length < 2) intro.push(intro[intro.length - 1]);
		const lines = { intro, win: strs(L.win, ['That was a good race.', 'Better luck next time.', 'Shall we go again?']) };
		const endings = strs(def.endings, [nm + ' crosses the finish line, and the crowd cheers.']);
		const rivalLine = typeof def.rivalLine === 'string' ? def.rivalLine : '...Let\u2019s settle this.';
		const A = def.ai || {};
		const B = charTables();
		const vals = {
			CHARS: c, SPR: sp, SKIN: skin, RATING: rating, RIVAL: rival, LINES: lines, ENDINGS: endings, RIVAL_LINE: rivalLine,
			TRIAL_EXTRA: Array.isArray(def.trials) ? deepClone(def.trials) : [],
			PREF: pickNum(A.pref, B.PREF ? (B.PREF[base] != null ? B.PREF[base] : 150) : 150),
			INVINCIBLE_DP: A.invincibleDp != null ? !!A.invincibleDp : !!(B.INVINCIBLE_DP && B.INVINCIBLE_DP[base]),
			COMBO_RANGE: A.comboRange === false ? null : (B.COMBO_RANGE ? B.COMBO_RANGE[typeof A.comboRange === 'string' ? A.comboRange : base] : null)
		};
		if(def.displayName) vals.DISPLAY = String(def.displayName);

		// 4. музыка: id другой темы (по умолчанию — база) или файл из мода
		const mus = def.music === undefined ? base : def.music;
		let musicProp = null;
		if(typeof mus === 'string' && mus !== id) {
			if(ctx.assets && ctx.assets.has(mus)) musicProp = { value: ctx.assets.url(mus), configurable: true, enumerable: true, writable: true };
			else if(/^(https?:|blob:|data:)/.test(mus)) musicProp = { value: mus, configurable: true, enumerable: true, writable: true };
			else musicProp = { get: () => Music.url(mus), configurable: true, enumerable: true };
		}

		// 5. хуки
		const hk = {};
		for(const k of ['onDealDamage', 'onEvent', 'onTick']) {
			if(def[k] == null) continue;
			if(typeof def[k] !== 'function') throw new TypeError('UmaAPI.addCharacter: "' + k + '" must be a function');
			hk[k] = def[k];
		}

		// --- внести в игру
		CUSTOM[id] = { id, mod: ctx.mod || null, base, themeSlot: !!def.themeSlot };
		try {
			const T = charTables();
			for(const [n, v] of Object.entries(vals)) if(T[n] && v !== undefined && v !== null) T[n][id] = v;
			if(T.SKIN_SET) delete T.SKIN_SET[id];
			if(musicProp && typeof Music !== 'undefined') Object.defineProperty(Music.urls, id, musicProp);
			if(def.themeSlot && typeof THEME_IDS !== 'undefined' && !THEME_IDS.includes(id)) THEME_IDS.push(id);
			if(!ROSTER.includes(id)) ROSTER.push(id);
			if(Object.keys(hk).length) CHAR_HOOKS[id] = hk;
		} catch (e) { forceRemoveChar(id); throw e; }
	}
	const anims_len = (anims, k) => (anims && anims[k] ? anims[k][1] : 2);

	async function addCharacter(def, ctx) {
		ctx = ctx || {};
		if(!def || typeof def !== 'object') throw new TypeError('UmaAPI.addCharacter: pass an object');
		const id = String(def.id || '').trim();
		if(!ID_RE.test(id)) throw new Error('UmaAPI.addCharacter: "id" must be 2-16 characters: a-z, 0-9, _ (starting with a letter)');
		const own = () => {
			if(CHARS[id] && !CUSTOM[id]) throw new Error('UmaAPI.addCharacter: "' + id + '" is a built-in runner id');
			if(CUSTOM[id] && ctx.mod && CUSTOM[id].mod && CUSTOM[id].mod !== ctx.mod) throw new Error('UmaAPI.addCharacter: "' + id + '" is already added by mod "' + CUSTOM[id].mod + '"');
		};
		own();
		const base = def.base || 'kb';
		if(base === id || !CHARS[base] || !SPR[base]) throw new Error('UmaAPI.addCharacter: unknown base runner "' + base + '" (see getCharacters())');
		const S = def.sprites;
		if(!S || typeof S !== 'object') throw new TypeError('UmaAPI.addCharacter: "sprites" is required: { left, right, anims?, cols? }');

		const [left, right] = await Promise.all([toImage(S.left || S.img, ctx.assets, 'left'), toImage(S.right || S.imgR, ctx.assets, 'right')]);
		if(left.width !== right.width || left.height !== right.height) throw new Error('UmaAPI.addCharacter: sprites.left and sprites.right must be the same size');
		const cols = (S.cols | 0) || Math.round(left.width / 64);
		let anims = S.anims;
		if(!anims) {
			if(SPR[base].cols !== cols) throw new Error('UmaAPI.addCharacter: sheet has ' + cols + ' columns but base "' + base + '" has ' + SPR[base].cols + ' — pass sprites.anims');
			anims = SPR[base].anims;
		}
		checkAnims(anims, cols, Math.floor(left.height / 64));

		own();
		if(CUSTOM[id] && !removeCharacter(id)) throw new Error('UmaAPI.addCharacter: "' + id + '" is in the current match — try again after it');
		registerCharacter(id, base, def, { left, right, cols, anims }, ctx);
		emit('characterAdded', { id, mod: ctx.mod || null });
		return { id, mod: ctx.mod || null, remove: () => removeCharacter(id) };
	}

	function getCharacter(id) {
		const c = CHARS[id];
		if(!c) return null;
		const u = CUSTOM[id];
		return { id, name: nameOf(id), short: c.short, archetype: c.arch, hp: c.hp, color: c.color, color2: c.color2, blurb: c.blurb || '',
			rating: (typeof RATING !== 'undefined' && RATING[id]) || null, rival: (typeof RIVAL !== 'undefined' && RIVAL[id]) || null,
			custom: !!u, mod: u ? u.mod : null, base: u ? u.base : null, moves: Object.keys(c.moves) };
	}

	Object.assign(window.UmaAPI, {
		addCharacter: def => addCharacter(def, {}),
		removeCharacter, getCharacter, hasCharacter: id => !!CHARS[id],
		loadImage, floatText, rng: () => rnd()
	});


	// --- меню: выбор сложности 1..N стрелками (родное переключение 1..4 блокируем, пока есть чужие сложности)
	const onCpuRow = () => DIFFS.length > 0 && UI.screen === 'mode' && MODES[UI.modeIdx][1] === 'cpu';
	const stepLevel = dir => { const n = maxLevel(); cpuLevel = ((cpuLevel - 1 + dir + n) % n) + 1; Sfx.play('menu'); };

	const origKb = window.__origKbInput || (window.__origKbInput = window.kbInput);
	window.kbInput = function(i, edges) {
		const res = origKb.apply(this, arguments);
		if(onCpuRow()) {
			if(i === 0) {
				const hasR = edges.includes('ArrowRight') || edges.includes('KeyD');
				const hasL = edges.includes('ArrowLeft') || edges.includes('KeyA');
				if(hasR !== hasL) stepLevel(hasR ? 1 : -1);
			}
			res.l = 0; res.r = 0;
		}
		return res;
	};
	const origPad = window.__origPadInput || (window.__origPadInput = window.padInput);
	const padLast = [[false, false], [false, false]], padFrameAt = [-1, -1];
	window.padInput = function(i) {
		const res = origPad.apply(this, arguments);
		if(onCpuRow() && res.o) {
			if(padFrameAt[i] !== frameNo) {
				padFrameAt[i] = frameNo;
				const r = res.o.r && !padLast[i][0], l = res.o.l && !padLast[i][1];
				padLast[i] = [!!res.o.r, !!res.o.l];
				if(!!r !== !!l) stepLevel(r ? 1 : -1);
			}
			res.o.l = 0; res.o.r = 0;
		}
		return res;
	};

	// --- выбор персонажа: если у сложности есть opponent — P2 выбирается и подтверждается сам
	const forcedIdx = d => (d && d.opponent ? ROSTER.indexOf(d.opponent) : -1);
	const selectedDiff = () => (UI.pendingMode === 'cpu' ? diffAt(cpuLevel) : null);
	function diffPreTick() {
		const d = UI.screen === 'select' ? selectedDiff() : null, fi = forcedIdx(d);
		if(fi >= 0 && !UI.selDone[0]) { UI.sel[1] = fi; UI.pal[1] = d.opponentPalette; }
	}
	function diffPostTick(s0) {
		const d = UI.screen === 'select' ? selectedDiff() : null, fi = forcedIdx(d);
		if(fi >= 0 && UI.selDone[0] && !UI.selDone[1]) {
			UI.sel[1] = fi; UI.pal[1] = d.opponentPalette; UI.selDone[1] = true; Sfx.play('stamp');
		}
		if(UI.screen !== s0) {
			if(curDiff && ['mode', 'title', 'select', 'stage', 'mods'].includes(UI.screen)) {
				const old = curDiff; curDiff = null;
				safe('onMatchEnd', () => old.onMatchEnd && old.onMatchEnd({ G }));
			}
			emit('screenChange', { from: s0, to: UI.screen });
		}
	}

	// --- матч: старт сложности и подмена ввода P2
	const origBegin = window.__origBeginLocalMatch || (window.__origBeginLocalMatch = window.beginLocalMatch);
	window.beginLocalMatch = function() {
		const d = selectedDiff(), fi = forcedIdx(d);
		if(fi >= 0) { UI.sel[1] = fi; UI.pal[1] = d.opponentPalette; }
		if(curDiff) { const old = curDiff; curDiff = null; safe('onMatchEnd', () => old.onMatchEnd && old.onMatchEnd({ G })); }
		origBegin.apply(this, arguments);
		curDiff = G.mode === 'cpu' ? d : null;
		if(curDiff) safe('onMatchStart', () => curDiff.onMatchStart && curDiff.onMatchStart({ G, level: cpuLevel }));
		emit('matchStart', { mode: G.mode, level: G.mode === 'cpu' ? cpuLevel : 0, difficulty: curDiff ? { id: curDiff.id, name: curDiff.name } : null });
	};
	const origGI = window.__origGameInputs || (window.__origGameInputs = window.gameInputs);
	window.gameInputs = function(raw) {
		const result = origGI.apply(this, arguments);
		const d = curDiff;
		if(d && d.ai && G.mode === 'cpu' && G.p && G.p.length === 2) {
			try { const inp = d.ai(G.p[1], G.p[0], { raw, G, level: cpuLevel }); if(inp) result[1] = inp; }
			catch (e) { if(!d.__err) { d.__err = 1; console.error('[UmaAPI] difficulty "' + d.id + '" ai():', e); } }
		}
		if(INPUT_OVERRIDES.length && G.p && G.p.length === 2 && G.mode !== 'online') {
			for(const o of INPUT_OVERRIDES.slice()) {
				const me = G.p[o.side];
				if(!me) continue;
				const inp = safe('overrideInput', () => o.fn(me, G.p[1 - o.side], { raw, G, input: result[o.side] }));
				if(inp && typeof inp === 'object') result[o.side] = { ...NEUTRAL, ...inp };
			}
		}
		return result;
	};

	// --- CONTROLS: категории модов (только у модов с settings.json)
	const origBindKey = window.__origBindKey || (window.__origBindKey = window.bindKey);
	const origBindPad = window.__origBindPad || (window.__origBindPad = window.bindPad);

	const forEachBind = fn => { for(const m of REG.list) for(const c of m.controls) fn(m, c, getBind(m.name, c.id)); };
	function freeKeyEverywhere(code, exMod, exId) {
		for(const i of [0, 1]) for(const [a] of ACTIONS) KEYMAP[i][a] = KEYMAP[i][a].filter(c => c !== code);
		forEachBind((m, c, b) => { if(b.key === code && !(m.name === exMod && c.id === exId)) setBind(m.name, c.id, { key: null }); });
		saveControls(); saveBinds();
	}
	function freePadEverywhere(btn, exMod, exId) {
		for(const [a] of ACTIONS) PADMAP[a] = PADMAP[a].filter(b => b !== btn);
		forEachBind((m, c, b) => { if(b.pad === btn && !(m.name === exMod && c.id === exId)) setBind(m.name, c.id, { pad: null }); });
		saveControls(); saveBinds();
	}

	window.bindKey = function(player, action, code) {
		const w = UI.ctl && UI.ctl.wait;
		if(w && w.mod) {
			freeKeyEverywhere(code, w.mod, w.action);
			setBind(w.mod, w.action, { key: code }); saveBinds(); Sfx.play('ok');
			return;
		}
		origBindKey.apply(this, arguments);
		forEachBind((m, c, b) => { if(b.key === code) setBind(m.name, c.id, { key: null }); });
		saveBinds();
	};
	window.bindPad = function(action, btn) {
		origBindPad.apply(this, arguments);
		forEachBind((m, c, b) => { if(b.pad === btn) setBind(m.name, c.id, { pad: null }); });
		saveBinds();
	};

	function ctlRows() {
		const rows = ACTIONS.map(([a, lbl]) => ({ a, label: lbl }));
		for(const m of REG.list) {
			if(!m.controls.length) continue;
			rows.push({ cat: m.name, on: m.enabled });
			for(const c of m.controls) rows.push({ mod: m.name, id: c.id, label: c.label });
		}
		rows.push({ label: 'Reset to defaults', act: 'reset' }, { label: 'Back', act: 'back' });
		return rows;
	}
	window.controlsRows = ctlRows;

	const CTL_VIS = 15;
	window.drawControls = function() {
		menuBg(0.86);
		const C = UI.ctl || { row: 0, col: 0, top: 0 };
		const rows = ctlRows();
		topBar('CONTROLS', 'saved in this browser');
		panel(30, 52, W - 60, 440, PAL.turf);
		const xs = [56, 350, 550, 750];
		['ACTION', ...CTL_COLS].forEach((h, k) => label(h, xs[k], 72, 15, PAL.gold, 'left', 900, true));

		let top = C.top || 0;
		const need = rows[C.row - 1] && rows[C.row - 1].cat ? C.row - 1 : C.row;
		if(need < top) top = need;
		if(C.row >= top + CTL_VIS) top = C.row - CTL_VIS + 1;
		top = Math.max(0, Math.min(top, Math.max(0, rows.length - CTL_VIS)));
		if(UI.ctl) UI.ctl.top = top;

		rows.slice(top, top + CTL_VIS).forEach((r, k) => {
			const i = top + k, y = 94 + k * 24.4, selRow = i === C.row;
			if(r.cat) {
				slant(40, y - 11, W - 92, 22, 6, 'rgba(255,255,255,.07)');
				label(r.cat, xs[0], y, 16, PAL.gold, 'left', 900, true);
				label(r.on ? 'ENABLED' : 'DISABLED', W - 70, y, 12, r.on ? '#9dffb4' : PAL.dim, 'right', 800);
				return;
			}
			if(selRow) slant(40, y - 11, W - 92, 22, 6, 'rgba(255,255,255,.1)');
			label(r.label, xs[0] + (r.mod ? 14 : 0), y, 16, r.act ? PAL.gold : '#fff', 'left', r.act ? 900 : 700, !!r.act);
			if(r.act) return;
			let cells;
			if(r.mod) {
				const b = getBind(r.mod, r.id) || {};
				cells = [b.key ? keyName(b.key) : '—', '', b.pad != null ? (PADNAMES[b.pad] || 'B' + b.pad) : '—'];
			} else {
				cells = [KEYMAP[0][r.a].map(keyName).join(' / ') || '—', KEYMAP[1][r.a].map(keyName).join(' / ') || '—', (PADMAP[r.a] || []).map(bt => PADNAMES[bt] || 'B' + bt).join(' / ') || '—'];
			}
			cells.forEach((t, c) => {
				if(r.mod && c === 1) return;
				const active = selRow && C.col === c, waiting = active && UI.ctl && UI.ctl.wait;
				if(active) slant(xs[c + 1] - 10, y - 11, 180, 22, 6, waiting ? PAL.gold : PAL.rose);
				label(waiting ? (c < 2 ? 'press a key…' : 'press a button…') : t, xs[c + 1], y, 15, waiting ? PAL.ink : active ? '#fff' : '#7fe0ff', 'left', 700);
			});
		});
		if(top > 0) label('▲', W - 50, 72, 13, PAL.dim, 'right', 700, true);
		if(top + CTL_VIS < rows.length) label('▼', W - 50, 466, 13, PAL.dim, 'right', 700, true);
		drawPadTest(474);
		const w = UI.ctl && UI.ctl.wait;
		const cur = rows[C.row];
		hintBar(w ? 'Press the new input    ·    Esc to cancel'
			: '↑ ↓ action    ·    ← → column    ·    Enter / F rebind' + (cur && cur.mod ? '    ·    Del clear' : '') + '    ·    Esc back    ·    ` toggles hitboxes in a match');
	};

	window.controlsTick = function(edges, esc, enter, e) {
		const C = UI.ctl || (UI.ctl = { row: 0, col: 0, wait: null, cool: 0, top: 0 });
		const rows = ctlRows();
		C.row = Math.max(0, Math.min(C.row, rows.length - 1));
		if(rows[C.row].cat) C.row = Math.min(C.row + 1, rows.length - 1);

		if(C.wait && C.wait.kind === 'pad') {
			const pads = getPads(); let pressed = -1;
			for(const gp of pads) gp.buttons.forEach((bt, i) => { if(bt.pressed && !padPrevBtns.includes(i) && pressed < 0) pressed = i; });
			padPrevBtns = []; for(const gp of pads) gp.buttons.forEach((bt, i) => bt.pressed && padPrevBtns.push(i));
			if(esc) C.wait = null;
			else if(pressed >= 0 && pressed !== 9) {
				if(C.wait.mod) {
					freePadEverywhere(pressed, C.wait.mod, C.wait.action);
					setBind(C.wait.mod, C.wait.action, { pad: pressed }); saveBinds(); Sfx.play('ok');
				} else window.bindPad(C.wait.action, pressed);
				C.wait = null; C.cool = 12;
			}
			return;
		}
		if(C.wait) return;
		if(C.cool > 0) { C.cool--; return; }
		const has = k => edges.includes(k);
		const step = d => {
			let n = C.row;
			do { n = (n + rows.length + d) % rows.length; } while(rows[n].cat);
			C.row = n;
			if(rows[n].mod && C.col === 1) C.col = 0;
			Sfx.play('menu');
		};
		const side = d => {
			let c = (C.col + 3 + d) % 3;
			if(rows[C.row].mod && c === 1) c = (c + 3 + d) % 3;
			C.col = c; Sfx.play('menu');
		};
		if(has('ArrowUp') || has('KeyW') || e.u) step(-1);
		if(has('ArrowDown') || has('KeyS') || e.d) step(1);
		if(has('ArrowLeft') || has('KeyA') || e.l) side(-1);
		if(has('ArrowRight') || has('KeyD') || e.r) side(1);
		if(esc) { UI.screen = UI.back; UI.ctl = null; Sfx.play('back'); return; }

		const r = rows[C.row];
		if(r.mod && (has('Delete') || has('Backspace'))) {
			setBind(r.mod, r.id, C.col === 2 ? { pad: null } : { key: null }); saveBinds(); Sfx.play('back');
			return;
		}
		if(enter || has('KeyF') || e.L || e.S) {
			if(r.act === 'reset') {
				window.resetControls(); modBinds = {}; saveBinds();
				Sfx.play('ok'); toast('Controls reset to defaults');
			} else if(r.act === 'back') { UI.screen = UI.back; UI.ctl = null; }
			else if(r.mod) {
				C.wait = C.col === 2 ? { kind: 'pad', mod: r.mod, action: r.id } : { kind: 'key', player: 0, mod: r.mod, action: r.id };
				padPrevBtns = []; for(const gp of getPads()) gp.buttons.forEach((bt, i) => bt.pressed && padPrevBtns.push(i));
				Sfx.play('ok');
			} else {
				C.wait = C.col < 2 ? { kind: 'key', player: C.col, action: r.a } : { kind: 'pad', action: r.a };
				padPrevBtns = []; for(const gp of getPads()) gp.buttons.forEach((bt, i) => bt.pressed && padPrevBtns.push(i));
				Sfx.play('ok');
			}
		}
	};

	loadModsFromDB();

	toast('UmaAPI ' + API_VERSION + ' ready · mods are saved permanently');
})();