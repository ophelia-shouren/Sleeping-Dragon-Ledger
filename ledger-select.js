(() => {
  if (!HTMLDialogElement.prototype.showModal || !window.PointerEvent) return;

  function getSelect(event) {
    const select = event.target.closest?.('select');
    return select && !select.classList.contains('ledger-select-source') && !select.multiple && select.size <= 1 && !select.matches(':disabled') ? select : null;
  }

  function openOptions(select) {
    if (!select.isConnected || !select.options.length || document.getElementById('ledgerSelectPicker')) return;
    const modal = document.createElement('dialog');
    modal.id = 'ledgerSelectPicker';
    modal.setAttribute('aria-labelledby', 'ledgerSelectTitle');

    const heading = document.createElement('h2');
    heading.id = 'ledgerSelectTitle';
    heading.textContent = select.getAttribute('aria-label') || select.labels?.[0]?.firstChild?.textContent.trim() || '选择选项';
    const choices = document.createElement('div');
    choices.className = 'ledger-select-options';

    const rows = new Map();
    let group;
    for (const [index, option] of Array.from(select.options).entries()) {
      if (option.hidden || option.parentElement.hidden) continue;
      const parent = option.parentElement;
      if (parent.tagName === 'OPTGROUP' && group !== parent) {
        group = parent;
        const label = document.createElement('strong');
        label.className = 'ledger-select-group';
        label.textContent = group.label;
        choices.append(label);
      }
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'ledger-select-option';
      button.disabled = option.disabled || (parent.tagName === 'OPTGROUP' && parent.disabled);
      button.setAttribute('aria-pressed', String(option.selected));
      button.textContent = option.label;
      button.addEventListener('click', () => {
        modal.close();
        if (!select.isConnected || select.options[index] !== option || select.selectedIndex === index) return;
        select.selectedIndex = index;
        select.dispatchEvent(new Event('input', {bubbles:true}));
        select.dispatchEvent(new Event('change', {bubbles:true}));
      });
      choices.append(button);
      rows.set(index, button);
    }
    if (!rows.size) return;

    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'ledger-select-cancel';
    cancel.textContent = '取消';
    cancel.addEventListener('click', () => modal.close());
    modal.addEventListener('click', event => {
      if (event.target !== modal) return;
      const rect = modal.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) modal.close();
    });
    modal.addEventListener('close', () => {
      modal.remove();
      if (select.isConnected) select.focus({preventScroll:true});
    }, {once:true});

    modal.append(heading, choices, cancel);
    const active = rows.get(select.selectedIndex);
    const enabled = [...rows.values()].filter(button => !button.disabled);
    const first = active && !active.disabled ? active : enabled[0] || cancel;
    first.autofocus = true;
    choices.addEventListener('keydown', event => {
      if (!['ArrowDown','ArrowUp','Home','End'].includes(event.key) || !enabled.length) return;
      event.preventDefault();
      const current = enabled.indexOf(document.activeElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? enabled.length - 1 :
        Math.max(0, Math.min(enabled.length - 1, current + (event.key === 'ArrowDown' ? 1 : -1)));
      enabled[next].focus();
    });
    document.body.append(modal);
    modal.showModal();
    const scroll = first.offsetTop - choices.offsetTop - choices.clientHeight / 2;
    if (scroll > 0) choices.scrollTop = scroll;
  }

  document.addEventListener('pointerdown', event => {
    if (event.button === 0 && getSelect(event)) event.preventDefault();
  }, true);
  document.addEventListener('mousedown', event => {
    if (event.button === 0 && getSelect(event)) event.preventDefault();
  }, true);
  document.addEventListener('click', event => {
    const select = getSelect(event);
    if (!select) return;
    event.preventDefault();
    select.focus({preventScroll:true});
    openOptions(select);
  }, true);
  document.addEventListener('keydown', event => {
    const select = getSelect(event);
    if (!select || !['Enter',' ','ArrowDown','ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    openOptions(select);
  }, true);
})();
