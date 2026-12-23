import { el } from './dom.ts';
import { getLanguage, onLanguageChange, t } from '../i18n/index.ts';
import { saasApi } from '../services/saasApi.ts';
import type {
  SupportedAssistantLang,
  TradingAssistantMessage,
  TradingAssistantSnapshotInput,
} from '../saas/types.ts';

export interface TradingAssistantWidgetOptions {
  getSnapshot: () => TradingAssistantSnapshotInput | null;
}

export class TradingAssistantWidget {
  private readonly root: HTMLElement;
  private readonly launcherBtn: HTMLButtonElement;
  private readonly drawer: HTMLElement;
  private readonly messagesHost: HTMLElement;
  private readonly inputEl: HTMLTextAreaElement;
  private readonly sendBtn: HTMLButtonElement;
  private readonly attachCb: HTMLInputElement;
  private readonly titleEl: HTMLElement;
  private readonly subtitleEl: HTMLElement;
  private readonly attachLblText: HTMLElement;
  private readonly disclaimerEl: HTMLElement;
  private readonly quickRow: HTMLElement;
  private readonly launcherLabel: HTMLElement;
  private readonly unsubLang: () => void;
  private readonly history: TradingAssistantMessage[] = [];
  private isOpen = false;
  private isSending = false;

  constructor(private readonly options: TradingAssistantWidgetOptions) {
    this.root = el('div', 'fixed bottom-4 end-4 z-[55] flex flex-col items-end gap-3 pointer-events-none');

    // Expandable Chat Drawer
    this.drawer = el(
      'div',
      'hidden pointer-events-auto w-[calc(100vw-32px)] sm:w-[390px] max-h-[72vh] rounded-2xl border border-[#D4AF37]/45 bg-[#090D16]/98 backdrop-blur-xl shadow-2xl shadow-black/80 flex flex-col overflow-hidden novexia-asst-panel',
    );

    const head = el(
      'div',
      'px-4 py-3 border-b border-[#D4AF37]/25 bg-gradient-to-r from-[#D4AF37]/15 via-[#0E131F] to-[#0B111C] flex items-center justify-between gap-2',
    );
    const hLeft = el('div', 'flex items-center gap-2.5 min-w-0');
    const orb = el(
      'span',
      'w-8 h-8 rounded-full bg-gradient-to-br from-[#F0D98A] via-[#D4AF37] to-[#8C6D1F] flex items-center justify-center text-[#06080D] text-xs font-black shadow-[0_0_16px_rgba(212,175,55,0.5)] shrink-0',
      'IA',
    );
    const hMeta = el('div', 'min-w-0');
    this.titleEl = el('div', 'font-[Manrope] text-xs font-extrabold text-white truncate', t('asst.title'));
    this.subtitleEl = el('div', 'text-[10px] text-[#F0D98A]/90 truncate', t('asst.subtitle'));
    hMeta.append(this.titleEl, this.subtitleEl);
    hLeft.append(orb, hMeta);

    const closeBtn = el(
      'button',
      'w-7 h-7 rounded-lg border border-white/[0.14] text-[#CBD5E1] hover:text-white text-sm font-bold cursor-pointer flex items-center justify-center shrink-0',
      '×',
    );
    closeBtn.type = 'button';
    closeBtn.addEventListener('click', () => this.toggle(false));
    head.append(hLeft, closeBtn);

    this.messagesHost = el('div', 'flex-1 min-h-[200px] max-h-[340px] overflow-y-auto px-3.5 py-3 space-y-2.5 text-xs');

    // Quick Trading Chips
    this.quickRow = el('div', 'px-3.5 py-2 border-t border-white/[0.06] flex flex-wrap gap-1.5');

    // Composer
    const composer = el('div', 'p-3 border-t border-white/[0.08] bg-[#06080D]/80 space-y-2');
    const attachLbl = el('label', 'flex items-center gap-2 text-[10px] text-[#94A3B8] cursor-pointer select-none');
    this.attachCb = document.createElement('input');
    this.attachCb.type = 'checkbox';
    this.attachCb.checked = true;
    this.attachCb.className = 'accent-[#D4AF37] w-3.5 h-3.5 shrink-0';
    this.attachLblText = el('span', '', t('asst.attachSnap'));
    attachLbl.append(this.attachCb, this.attachLblText);

    const inputRow = el('div', 'flex items-end gap-2');
    this.inputEl = document.createElement('textarea');
    this.inputEl.rows = 2;
    this.inputEl.maxLength = 1200;
    this.inputEl.placeholder = t('asst.placeholder');
    this.inputEl.className =
      'flex-1 resize-none px-3 py-2 rounded-xl bg-[#0D1119] border border-white/[0.14] text-xs text-white focus:border-[#D4AF37]/60 focus:outline-none';
    this.inputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        void this.sendMessage(this.inputEl.value);
      }
    });

    this.sendBtn = el(
      'button',
      'px-3.5 py-2.5 rounded-xl bg-gradient-to-r from-[#D4AF37] to-[#E5C65C] text-[#06080D] text-xs font-extrabold hover:brightness-110 cursor-pointer disabled:opacity-50 shrink-0',
      t('asst.send'),
    ) as HTMLButtonElement;
    this.sendBtn.type = 'button';
    this.sendBtn.addEventListener('click', () => {
      void this.sendMessage(this.inputEl.value);
    });

    inputRow.append(this.inputEl, this.sendBtn);
    this.disclaimerEl = el('p', 'text-[10px] text-[#64748B] leading-tight', t('asst.disclaimer'));
    composer.append(attachLbl, inputRow, this.disclaimerEl);

    this.drawer.append(head, this.messagesHost, this.quickRow, composer);

    // Floating Launcher Pill
    this.launcherBtn = el(
      'button',
      'pointer-events-auto inline-flex items-center gap-2 px-4 py-2.5 rounded-full bg-gradient-to-r from-[#D4AF37] via-[#F0D98A] to-[#C89B2B] text-[#06080D] text-xs font-extrabold shadow-[0_6px_28px_rgba(212,175,55,0.45)] hover:brightness-110 cursor-pointer transition',
    ) as HTMLButtonElement;
    this.launcherBtn.type = 'button';
    const dot = el('span', 'w-2 h-2 rounded-full bg-[#10B981] animate-pulse shrink-0');
    this.launcherLabel = el('span', '', t('asst.openBtn'));
    this.launcherBtn.append(dot, this.launcherLabel);
    this.launcherBtn.addEventListener('click', () => this.toggle(!this.isOpen));

    this.root.append(this.drawer, this.launcherBtn);

    this.renderGreetingAndChips();
    this.unsubLang = onLanguageChange(() => this.syncLanguage());
  }

  getElement(): HTMLElement {
    return this.root;
  }

  toggle(open: boolean): void {
    this.isOpen = open;
    this.drawer.classList.toggle('hidden', !open);
    if (open) {
      setTimeout(() => this.inputEl.focus(), 50);
    }
  }

  private syncLanguage(): void {
    this.titleEl.textContent = t('asst.title');
    this.subtitleEl.textContent = t('asst.subtitle');
    this.launcherLabel.textContent = t('asst.openBtn');
    this.inputEl.placeholder = t('asst.placeholder');
    this.sendBtn.textContent = t('asst.send');
    this.attachLblText.textContent = t('asst.attachSnap');
    this.disclaimerEl.textContent = t('asst.disclaimer');
    this.renderQuickChips();
    if (this.history.length === 0) {
      this.renderGreetingAndChips();
    }
  }

  private renderGreetingAndChips(): void {
    this.messagesHost.replaceChildren();
    this.appendBubble('assistant', t('asst.greeting'));
    this.renderQuickChips();
  }

  private renderQuickChips(): void {
    this.quickRow.replaceChildren();
    const prompts = [t('asst.q1'), t('asst.q2'), t('asst.q3')];
    for (const q of prompts) {
      const chip = el(
        'button',
        'px-2.5 py-1 rounded-full border border-[#D4AF37]/30 bg-[#D4AF37]/[0.08] text-[#F0D98A] text-[10px] font-semibold hover:bg-[#D4AF37]/20 cursor-pointer transition text-start',
        q,
      );
      chip.type = 'button';
      chip.addEventListener('click', () => {
        void this.sendMessage(q);
      });
      this.quickRow.appendChild(chip);
    }
  }

  private appendBubble(role: 'user' | 'assistant' | 'error', text: string): HTMLElement {
    const row = el('div', `flex ${role === 'user' ? 'justify-end' : 'justify-start'}`);
    const cls =
      role === 'user'
        ? 'max-w-[85%] rounded-2xl rounded-ee-sm px-3.5 py-2 bg-[#D4AF37] text-[#06080D] font-semibold whitespace-pre-wrap leading-relaxed'
        : role === 'error'
          ? 'max-w-[92%] rounded-2xl rounded-es-sm px-3.5 py-2 border border-[#EF4444]/40 bg-[#EF4444]/12 text-[#FCA5A5] whitespace-pre-wrap leading-relaxed'
          : 'max-w-[92%] rounded-2xl rounded-es-sm px-3.5 py-2.5 border border-white/[0.1] bg-[#111726] text-[#E2E8F0] whitespace-pre-wrap leading-relaxed';
    const bubble = el('div', cls, text);
    row.appendChild(bubble);
    this.messagesHost.appendChild(row);
    this.messagesHost.scrollTop = this.messagesHost.scrollHeight;
    return row;
  }

  private async sendMessage(raw: string): Promise<void> {
    const message = raw.trim();
    if (!message || this.isSending) return;
    this.isSending = true;
    this.sendBtn.disabled = true;
    this.inputEl.value = '';

    this.appendBubble('user', message);
    const thinkingRow = this.appendBubble('assistant', `✦ ${t('asst.thinking')}`);

    try {
      const lang = getLanguage() as SupportedAssistantLang;
      const snapshot = this.attachCb.checked ? this.options.getSnapshot() : null;
      const res = await saasApi.askTradingAssistant({
        message,
        history: this.history.slice(-8),
        lang,
        snapshot,
      });
      thinkingRow.remove();
      if (res.ok && res.reply) {
        this.history.push({ role: 'user', text: message });
        this.history.push({ role: 'assistant', text: res.reply });
        this.appendBubble('assistant', res.reply);
      } else if (res.status === 'NOT_CONFIGURED') {
        this.appendBubble('error', t('asst.errConfig'));
      } else {
        this.appendBubble('error', t('asst.errGeneric'));
      }
    } catch (err) {
      thinkingRow.remove();
      const msg = err instanceof Error ? err.message : '';
      this.appendBubble(
        'error',
        msg.toLowerCase().includes('gemini') || msg.includes('503')
          ? t('asst.errConfig')
          : t('asst.errGeneric'),
      );
    } finally {
      this.isSending = false;
      this.sendBtn.disabled = false;
      this.inputEl.focus();
    }
  }

  dispose(): void {
    this.unsubLang();
    this.root.remove();
  }
}
