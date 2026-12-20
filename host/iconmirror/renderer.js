(() => {
  'use strict';
  const grid = document.getElementById('grid');
  const api = window.mirrorAPI;
  let items = [];
  let selectedPath = '';

  function layout() {
    const padTop = 12;
    const padBottom = 64;
    const padLeft = 12;
    const padRight = 10;
    const cellW = 92;
    const cellH = 96;
    const cols = Math.max(1, Math.floor((window.innerWidth - padLeft - padRight) / cellW));
    const rows = Math.max(1, Math.floor((window.innerHeight - padTop - padBottom) / cellH));
    grid.style.gridTemplateRows = 'repeat(' + rows + ', ' + cellH + 'px)';
    grid.style.gridAutoColumns = cellW + 'px';
    grid.style.padding = padTop + 'px ' + padRight + 'px ' + padBottom + 'px ' + padLeft + 'px';
    return { cols, rows };
  }

  function updateSelection() {
    const kids = grid.children;
    for (let i = 0; i < kids.length; i++) {
      kids[i].classList.toggle('selected', kids[i].dataset.path === selectedPath);
    }
  }

  function render() {
    const dims = layout();
    grid.textContent = '';
    const frag = document.createDocumentFragment();
    for (const it of items) {
      const el = document.createElement('div');
      el.className = 'icon-item' + (it.path === selectedPath ? ' selected' : '');
      el.dataset.path = it.path;
      el.title = it.name;

      const img = document.createElement('img');
      img.draggable = false;
      if (it.icon) img.src = it.icon;

      const label = document.createElement('span');
      label.className = 'label';
      label.textContent = it.name;

      el.appendChild(img);
      el.appendChild(label);

      el.addEventListener('click', (e) => {
        e.stopPropagation();
        selectedPath = it.path;
        updateSelection();
      });
      el.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        api.open(it.path);
      });
      el.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        selectedPath = it.path;
        updateSelection();
        api.context({ path: it.path });
      });
      frag.appendChild(el);
    }
    grid.appendChild(frag);
    return dims;
  }

  document.addEventListener('click', () => {
    if (selectedPath) {
      selectedPath = '';
      updateSelection();
    }
  });
  document.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    api.context(null);
  });
  window.addEventListener('resize', () => render());

  api.onItems((next) => {
    items = Array.isArray(next) ? next : [];
    if (selectedPath && !items.some((x) => x.path === selectedPath)) selectedPath = '';
    render();
  });
  api.onResize(() => render());

  (async () => {
    try {
      const res = await api.load();
      items = (res && res.items) || [];
      const dims = render();
      api.log('rendered ' + items.length + ' items, viewport ' + window.innerWidth + 'x' + window.innerHeight
        + ', dpr ' + window.devicePixelRatio + ', grid ' + dims.cols + 'x' + dims.rows);
    } catch (err) {
      api.log('load failed: ' + (err && err.message));
    }
  })();
})();
