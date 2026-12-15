'use strict';

(() => {
  const sheets = new WeakMap();
  const lists = new WeakMap();
  const listSizes = {
    '#changelog': 3, '#reports tbody': 7, '#livList': 2, '#hgFleet': 4,
    '#achGrid': 6, '#misList': 4, '#misDaily': 3, '#carLadder': 5,
    '#chatList': 5, '#chatOnline': 6, '#chatReports': 3, '#liveList': 4,
    '#infoEvents': 4, '#infoAlerts': 4, '#metar': 6, '#fbList': 3,
    '#pilot-access-list': 6, '#navlog tbody': 5, '#alerts': 3,
    '#genList .gen-grid': 4, '#flightAdmin tbody': 6, '#hgHist tbody': 6,
    '#newsBody ul': 5
  };

  function show(node, visible) {
    node.toggleAttribute('data-fit-off', !visible);
  }

  function pager(label, onTurn) {
    const bar = document.createElement('nav');
    bar.className = 'fit-pager';
    bar.setAttribute('aria-label', label);
    const previous = document.createElement('button');
    const next = document.createElement('button');
    const status = document.createElement('span');
    status.setAttribute('aria-live', 'polite');
    for (const [button, direction, name] of [[previous, -1, 'Précédent'], [next, 1, 'Suivant']]) {
      button.type = 'button';
      button.className = 'btn small ghost';
      button.textContent = name;
      button.addEventListener('click', () => onTurn(direction));
    }
    bar.append(previous, status, next);
    return {
      bar,
      draw(page, count, title = '') {
        previous.disabled = page === 0;
        next.disabled = page >= count - 1;
        const text = (title ? title + ' · ' : '') + (page + 1) + ' / ' + count;
        if (status.textContent !== text) status.textContent = text;
        show(bar, count > 1);
      }
    };
  }

  function fitList(list, limit) {
    const owner = list.matches('#navlog tbody, #reports tbody, #flightAdmin tbody, #hgHist tbody, #genList .gen-grid') ? list.closest('[id]') : list;
    if (!owner) return;
    let state = lists.get(owner);
    if (!state) {
      state = { page: 0 };
      if (owner.dataset.fitStart !== undefined) {
        state.item = Number(owner.dataset.fitStart);
        delete owner.dataset.fitStart;
      }
      state.pager = pager('Pages de la liste', (direction) => {
        state.page += direction;
        fitList(state.list, state.limit);
        schedule();
      });
      state.pager.bar.classList.add('fit-list-pager');
      lists.set(owner, state);
    }
    if (state.list && state.list !== list) state.pager.bar.remove();
    Object.assign(state, { list, limit });
    const table = list.closest('table');
    const anchor = table || list;
    if (anchor.nextElementSibling !== state.pager.bar) anchor.after(state.pager.bar);
    const items = [...list.children].filter((item) => !item.hidden && !item.classList.contains('fit-pager'));
    const count = Math.max(1, Math.ceil(items.length / limit));
    if (state.item !== undefined) {
      state.page = Math.floor((state.item < 0 ? items.length - 1 : state.item) / limit);
      delete state.item;
    }
    state.page = Math.min(count - 1, Math.max(0, state.page));
    items.forEach((item, index) => show(item, Math.floor(index / limit) === state.page));
    state.pager.draw(state.page, count);
  }

  function fitBody(body) {
    let state = sheets.get(body);
    if (!state) {
      state = { page: 0 };
      state.pager = pager('Pages de cet écran', (direction) => {
        state.page += direction;
        update();
      });
      state.pager.bar.classList.add('fit-sheet-pager');
      sheets.set(body, state);
    }
    if (state.pager.bar.parentElement !== body) body.append(state.pager.bar);
    const sections = [...body.children].filter((item) => item !== state.pager.bar && !item.hidden);
    const fixed = sections.filter((item) => item.hasAttribute('data-page-fixed'));
    const items = sections.filter((item) => !item.hasAttribute('data-page-fixed'));
    const style = getComputedStyle(body);
    const gap = parseFloat(style.rowGap) || 0;
    const room = body.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    const space = room - fixed.reduce((height, item) => height + item.getBoundingClientRect().height + gap, 0);
    for (const item of items) {
      show(item, true);
      item.style.removeProperty('--fit-zoom');
    }
    const sizes = items.map((item) => {
      const css = getComputedStyle(item);
      return item.getBoundingClientRect().height + parseFloat(css.marginTop) + parseFloat(css.marginBottom);
    });
    const pages = [[]];
    let remaining = space;
    items.forEach((item, index) => {
      let page = pages.at(-1);
      const size = sizes[index];
      if (page.length && (item.hasAttribute('data-new-page') || size > remaining)) {
        page = [];
        pages.push(page);
        remaining = space;
      }
      page.push(item);
      remaining -= size + gap;
    });
    if (state.wanted) {
      const found = pages.findIndex((page) => page.some((item) => item.contains(state.wanted)));
      if (found >= 0) state.page = found;
      delete state.wanted;
    }
    state.page = Math.max(0, Math.min(pages.length - 1, state.page));
    const visible = pages[state.page];
    items.forEach((item, index) => {
      show(item, visible.includes(item));
      if (visible.length === 1 && visible[0] === item && sizes[index] > space && space > 0) {
        item.style.setProperty('--fit-zoom', Math.max(0.1, (space - 4) / sizes[index]));
      }
    });
    state.pager.draw(state.page, pages.length, visible.find((item) => item.dataset.pageTitle)?.dataset.pageTitle);
  }

  function fitDialog(dialog) {
    const box = dialog.querySelector('.modal-box');
    if (!box) return;
    box.style.removeProperty('--fit-zoom');
    const size = box.getBoundingClientRect().height;
    if (size > window.innerHeight - 24) box.style.setProperty('--fit-zoom', (window.innerHeight - 24) / size);
  }

  let pending = 0;
  function update() {
    pending = 0;
    const tab = document.querySelector('.tab.on');
    const dialogs = [...document.querySelectorAll('.modal:not([hidden])')];
    for (const root of [tab, ...dialogs]) {
      if (!root) continue;
      for (const [selector, limit] of Object.entries(listSizes)) {
        // Le Planning du jour reste sur une seule page, avec tous ses vols visibles.
        if (root.id === 'tab-planning' && selector === '#genList .gen-grid') continue;
        root.querySelectorAll(selector).forEach((list) => fitList(list, limit));
      }
    }
    if (tab?.id === 'tab-planning') {
      const body = tab.querySelector(':scope > .body:not([hidden])');
      if (body) {
        body.querySelectorAll('[data-fit-off]').forEach((node) => show(node, true));
        body.querySelectorAll('.fit-pager').forEach((node) => node.remove());
        [...body.children].forEach((node) => node.style.removeProperty('--fit-zoom'));
      }
    } else {
      tab?.querySelectorAll(':scope > .body:not([hidden])').forEach(fitBody);
    }
    dialogs.forEach(fitDialog);
    // Le briefing de Max affiche toutes ses rubriques sans pagination.
    // La fenetre de suivi de vol detachee conserve son comportement actuel.
    if (document.body.classList.contains('vol')) {
      document.querySelectorAll('.bw-body > .brief').forEach(fitBody);
    }
  }

  function schedule() {
    if (!pending) pending = requestAnimationFrame(update);
  }

  window.trackerViewport = {
    schedule,
    reveal(node) {
      const body = node.closest('.body');
      if (body && sheets.has(body)) sheets.get(body).wanted = node;
      schedule();
    },
    position(id, item) {
      const owner = document.getElementById(id);
      const state = lists.get(owner);
      if (state) state.item = item;
      else owner.dataset.fitStart = item;
      schedule();
    },
    atEnd(id) {
      const state = lists.get(document.getElementById(id));
      return !state || state.page >= Math.ceil(state.list.children.length / state.limit) - 1;
    }
  };

  new MutationObserver((changes) => {
    if (changes.some(({ target, addedNodes }) =>
      !target.closest?.('.fit-pager') && ![...addedNodes].some((node) => node.classList?.contains('fit-pager'))
      && target.closest?.('.tab.on, .modal, .content, .bw'))) schedule();
  }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'open'] });
  window.addEventListener('resize', schedule);
  document.addEventListener('load', schedule, true);
  document.fonts?.ready.then(schedule);
  schedule();
})();
