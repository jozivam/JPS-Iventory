/**
 * JPS ALMOXARIFADO - SMART SEARCH COMBOBOX REUTILIZÁVEL
 * Campo único de pesquisa inteligente (digite para filtrar -> clique ou Enter para selecionar).
 * Sem caixas duplicadas e sem listas longas para rolar manualmente.
 */
(function () {
  if (window.JpsSmartCombobox) return;

  function norm(str) {
    return String(str || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim();
  }

  function esc(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function injectStyles() {
    if (document.getElementById('jps-smart-combobox-css')) return;
    const style = document.createElement('style');
    style.id = 'jps-smart-combobox-css';
    style.textContent = `
      .jps-cb-wrap {
        position: relative;
        width: 100%;
      }
      .jps-cb-input-box {
        position: relative;
        display: flex;
        align-items: center;
      }
      .jps-cb-icon {
        position: absolute;
        left: 0.85rem;
        color: var(--text-dim, #94a3b8);
        font-size: 0.85rem;
        pointer-events: none;
        z-index: 2;
      }
      .jps-cb-input {
        width: 100%;
        padding-left: 2.35rem !important;
        padding-right: 2.35rem !important;
      }
      .jps-cb-clear {
        position: absolute;
        right: 0.5rem;
        top: 50%;
        transform: translateY(-50%);
        width: 26px;
        height: 26px;
        border: none;
        border-radius: 50%;
        background: transparent;
        color: var(--text-dim, #94a3b8);
        cursor: pointer;
        display: none;
        align-items: center;
        justify-content: center;
        z-index: 2;
      }
      .jps-cb-clear:hover {
        background: #f1f5f9;
        color: #0f172a;
      }
      .jps-cb-dropdown {
        display: none;
        position: absolute;
        top: calc(100% + 4px);
        left: 0;
        right: 0;
        background: #ffffff;
        border: 1.5px solid var(--border-color, #cbd5e1);
        border-radius: 10px;
        box-shadow: 0 14px 32px rgba(15, 23, 42, 0.16);
        max-height: 260px;
        overflow-y: auto;
        z-index: 1200;
        padding: 0.25rem 0;
      }
      .jps-cb-item {
        padding: 0.58rem 0.85rem;
        border-bottom: 1px solid #f1f5f9;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.65rem;
        transition: background 0.1s ease;
      }
      .jps-cb-item:last-child {
        border-bottom: none;
      }
      .jps-cb-item:hover,
      .jps-cb-item.focused {
        background: #eef2ff;
      }
      .jps-cb-item-main {
        min-width: 0;
        flex: 1;
      }
      .jps-cb-item-title {
        font-weight: 700;
        font-size: 0.84rem;
        color: var(--text-main, #0f172a);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .jps-cb-item-sub {
        font-size: 0.72rem;
        color: var(--text-muted, #64748b);
        margin-top: 2px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .jps-cb-badge {
        flex-shrink: 0;
        font-size: 0.72rem;
        font-weight: 700;
        padding: 2px 7px;
        border-radius: 6px;
        background: #f0fdfa;
        color: #0f766e;
        border: 1px solid #99f6e4;
        white-space: nowrap;
      }
      .jps-cb-empty {
        padding: 0.9rem;
        text-align: center;
        font-size: 0.8rem;
        color: var(--text-muted, #64748b);
      }
    `;
    document.head.appendChild(style);
  }

  /**
   * Cria e conecta um combobox inteligente de campo único.
   * config: {
   *   containerId: string,
   *   inputName: string,
   *   hiddenInputId?: string,
   *   placeholder?: string,
   *   iconClass?: string,
   *   height?: string,
   *   required?: boolean,
   *   initialValue?: string|number,
   *   items: Array<{ value, label, sublabel?, badge?, badgeStyle?, searchText?, meta? }>,
   *   emptyText?: string,
   *   onSelect?: (item | null) => void
   * }
   */
  function create(config) {
    injectStyles();
    const container = document.getElementById(config.containerId);
    if (!container) return null;

    const items = (config.items || []).map(it => ({
      ...it,
      _valStr: String(it.value ?? ''),
      _normSearch: norm(it.searchText || `${it.label || ''} ${it.sublabel || ''} ${it.badge || ''}`)
    }));

    const heightCss = config.height || '40px';
    const iconCls = config.iconClass || 'fa-solid fa-magnifying-glass';
    const hiddenIdAttr = config.hiddenInputId ? `id="${esc(config.hiddenInputId)}"` : '';

    container.classList.add('jps-cb-wrap');
    container.innerHTML = `
      <input type="hidden" ${hiddenIdAttr} name="${esc(config.inputName || '')}" value="">
      <div class="jps-cb-input-box">
        <i class="${esc(iconCls)} jps-cb-icon"></i>
        <input
          type="text"
          class="form-control jps-cb-input"
          placeholder="${esc(config.placeholder || 'Digite para pesquisar...')}"
          autocomplete="off"
          style="height: ${esc(heightCss)};"
        >
        <button type="button" class="jps-cb-clear" title="Limpar seleção">
          <i class="fa-solid fa-xmark"></i>
        </button>
      </div>
      <div class="jps-cb-dropdown"></div>
    `;

    const hiddenInput = container.querySelector('input[type="hidden"]');
    const textInput = container.querySelector('.jps-cb-input');
    const clearBtn = container.querySelector('.jps-cb-clear');
    const dropdown = container.querySelector('.jps-cb-dropdown');

    let filtrados = [];
    let focadoIdx = -1;
    let selecionado = null;

    function atualizarBotaoLimpar() {
      clearBtn.style.display = (textInput.value || hiddenInput.value) ? 'flex' : 'none';
    }

    function fecharDropdown() {
      dropdown.style.display = 'none';
      focadoIdx = -1;
    }

    function aplicarSelecao(item, dispararCallback = true) {
      selecionado = item || null;
      if (item) {
        hiddenInput.value = item._valStr;
        textInput.value = item.label || '';
        textInput.setCustomValidity('');
      } else {
        hiddenInput.value = '';
        textInput.value = '';
      }
      atualizarBotaoLimpar();
      fecharDropdown();
      if (dispararCallback && typeof config.onSelect === 'function') {
        config.onSelect(selecionado);
      }
    }

    function renderDropdown(termo) {
      const q = norm(termo);
      const tokens = q ? q.split(/\s+/).filter(Boolean) : [];

      filtrados = tokens.length === 0
        ? items.slice(0, 40)
        : items.filter(it => tokens.every(t => it._normSearch.includes(t))).slice(0, 40);

      focadoIdx = filtrados.length > 0 ? 0 : -1;

      if (filtrados.length === 0) {
        dropdown.innerHTML = `<div class="jps-cb-empty">${esc(config.emptyText || 'Nenhum resultado encontrado.')}</div>`;
        dropdown.style.display = 'block';
        return;
      }

      dropdown.innerHTML = filtrados.map((it, idx) => `
        <div class="jps-cb-item ${idx === 0 ? 'focused' : ''}" data-idx="${idx}">
          <div class="jps-cb-item-main">
            <div class="jps-cb-item-title">${esc(it.label)}</div>
            ${it.sublabel ? `<div class="jps-cb-item-sub">${esc(it.sublabel)}</div>` : ''}
          </div>
          ${it.badge ? `<span class="jps-cb-badge" ${it.badgeStyle ? `style="${esc(it.badgeStyle)}"` : ''}>${esc(it.badge)}</span>` : ''}
        </div>
      `).join('');

      dropdown.querySelectorAll('.jps-cb-item').forEach(el => {
        el.addEventListener('mousedown', (e) => {
          e.preventDefault();
          const idx = parseInt(el.getAttribute('data-idx'), 10);
          if (filtrados[idx]) aplicarSelecao(filtrados[idx], true);
        });
      });

      dropdown.style.display = 'block';
    }

    function atualizarFocoVisual() {
      const els = dropdown.querySelectorAll('.jps-cb-item');
      els.forEach((el, idx) => {
        el.classList.toggle('focused', idx === focadoIdx);
        if (idx === focadoIdx) el.scrollIntoView({ block: 'nearest' });
      });
    }

    textInput.addEventListener('focus', () => {
      renderDropdown(selecionado && textInput.value === selecionado.label ? '' : textInput.value);
    });

    textInput.addEventListener('input', () => {
      if (selecionado && textInput.value !== selecionado.label) {
        selecionado = null;
        hiddenInput.value = '';
        if (typeof config.onSelect === 'function') config.onSelect(null);
      }
      textInput.setCustomValidity('');
      atualizarBotaoLimpar();
      renderDropdown(textInput.value);
    });

    textInput.addEventListener('keydown', (e) => {
      if (dropdown.style.display !== 'block') {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          renderDropdown(textInput.value);
        }
        return;
      }

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (filtrados.length === 0) return;
        focadoIdx = (focadoIdx + 1) % filtrados.length;
        atualizarFocoVisual();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (filtrados.length === 0) return;
        focadoIdx = (focadoIdx - 1 + filtrados.length) % filtrados.length;
        atualizarFocoVisual();
      } else if (e.key === 'Enter') {
        if (focadoIdx >= 0 && filtrados[focadoIdx]) {
          e.preventDefault();
          aplicarSelecao(filtrados[focadoIdx], true);
        }
      } else if (e.key === 'Escape') {
        fecharDropdown();
      }
    });

    clearBtn.addEventListener('click', () => {
      aplicarSelecao(null, true);
      textInput.focus();
    });

    document.addEventListener('click', (e) => {
      if (!container.contains(e.target)) {
        fecharDropdown();
      }
    });

    // Validação automática ao submeter o formulário se required = true
    const form = container.closest('form');
    if (form && config.required) {
      form.addEventListener('submit', (e) => {
        if (!hiddenInput.value) {
          e.preventDefault();
          textInput.setCustomValidity('Selecione um item da lista de pesquisa.');
          textInput.reportValidity();
          textInput.focus();
          renderDropdown(textInput.value);
        }
      });
    }

    // Valor inicial opcional
    if (config.initialValue !== undefined && config.initialValue !== null && String(config.initialValue) !== '') {
      const found = items.find(it => it._valStr === String(config.initialValue));
      if (found) aplicarSelecao(found, false);
    }

    return {
      setValue(val, dispararCallback = true) {
        if (val === null || val === undefined || String(val) === '') {
          aplicarSelecao(null, dispararCallback);
          return;
        }
        const found = items.find(it => it._valStr === String(val));
        aplicarSelecao(found || null, dispararCallback);
      },
      getValue() {
        return hiddenInput.value;
      },
      getSelected() {
        return selecionado;
      },
      focus() {
        textInput.focus();
      }
    };
  }

  window.JpsSmartCombobox = { create };
})();
