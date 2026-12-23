import { el } from './dom.ts';
import { t } from '../i18n/index.ts';
import { isAdminOnlyNotificationKind, type NotificationDto } from '../saas/types.ts';

function notifStyle(kind: NotificationDto['kind']): { badge: string; cls: string } {
  switch (kind) {
    case 'PAYMENT_REQUEST_SUBMITTED':
      return {
        badge: t('notif.badgeNew'),
        cls: 'border-[#D4AF37]/50 bg-[#D4AF37]/15 text-[#F0D98A]',
      };
    case 'DELETION_REQUEST_SUBMITTED':
      return {
        badge: t('notif.badgeDeletion'),
        cls: 'border-[#EF4444]/50 bg-[#EF4444]/15 text-[#FCA5A5]',
      };
    case 'PAYMENT_APPROVED':
    case 'PAYMENT_CONFIRMED':
      return {
        badge: t('notif.badgeApproved'),
        cls: 'border-[#10B981]/45 bg-[#10B981]/12 text-[#6EE7B7]',
      };
    case 'PAYMENT_REJECTED':
      return {
        badge: t('notif.badgeRejected'),
        cls: 'border-[#EF4444]/45 bg-[#EF4444]/12 text-[#FCA5A5]',
      };
    case 'AD_FREE_ACTIVATED':
      return {
        badge: t('notif.badgeAdFree'),
        cls: 'border-[#10B981]/50 bg-[#10B981]/15 text-[#6EE7B7]',
      };
    case 'SUBSCRIPTION_ACTIVATED':
      return {
        badge: t('notif.badgeActivated'),
        cls: 'border-[#10B981]/45 bg-[#10B981]/12 text-[#6EE7B7]',
      };
    case 'SUBSCRIPTION_EXPIRED':
      return {
        badge: t('notif.badgeExpired'),
        cls: 'border-[#EF4444]/45 bg-[#EF4444]/12 text-[#FCA5A5]',
      };
    case 'SUBSCRIPTION_EXPIRING':
    case 'PAYMENT_RECEIVED':
      return {
        badge: t('notif.badgePending'),
        cls: 'border-[#F59E0B]/45 bg-[#F59E0B]/12 text-[#FCD34D]',
      };
    default:
      return {
        badge: t('notif.badgeSecurity'),
        cls: 'border-white/[0.18] bg-white/[0.06] text-[#CBD5E1]',
      };
  }
}

export function renderNotificationCenterPanel(options: {
  notifications: NotificationDto[];
  isAdmin?: boolean;
  onMarkRead: (id: string) => void;
  onMarkAllRead: () => void;
  onClose: () => void;
}): HTMLElement {
  const visible = options.isAdmin
    ? options.notifications
    : options.notifications.filter((n) => !isAdminOnlyNotificationKind(n.kind));
  const unread = visible.filter((n) => !n.read).length;

  const panel = el(
    'div',
    'fixed top-14 end-3 sm:end-6 z-50 w-[calc(100vw-24px)] max-w-md rounded-2xl border border-[#D4AF37]/40 bg-[#0D1119] shadow-2xl shadow-black/80 overflow-hidden',
  );

  const head = el(
    'div',
    'px-4 py-3 border-b border-white/[0.08] bg-[#06080D]/80 flex items-center justify-between gap-2',
  );
  const hLeft = el('div', 'flex items-center gap-2');
  hLeft.append(el('h3', 'font-[Manrope] text-sm font-extrabold text-white', t('notif.title')));
  if (unread > 0) {
    hLeft.append(
      el(
        'span',
        'px-2 py-0.5 rounded-full bg-[#D4AF37] text-[#06080D] text-[10px] font-extrabold tabular-nums',
        `${unread}`,
      ),
    );
  }

  const hRight = el('div', 'flex items-center gap-2');
  if (unread > 0) {
    const allBtn = el(
      'button',
      'text-[11px] font-semibold text-[#F0D98A] hover:underline cursor-pointer whitespace-nowrap',
      t('notif.markAll'),
    );
    allBtn.type = 'button';
    allBtn.addEventListener('click', options.onMarkAllRead);
    hRight.appendChild(allBtn);
  }
  const closeBtn = el(
    'button',
    'w-7 h-7 rounded-lg border border-white/[0.12] text-[#CBD5E1] hover:text-white text-sm font-bold cursor-pointer flex items-center justify-center',
    '×',
  );
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', t('common.close'));
  closeBtn.addEventListener('click', options.onClose);
  hRight.appendChild(closeBtn);
  head.append(hLeft, hRight);
  panel.appendChild(head);

  const body = el('div', 'max-h-[420px] overflow-y-auto divide-y divide-white/[0.06]');
  if (visible.length === 0) {
    body.appendChild(el('div', 'p-6 text-center text-xs text-[#94A3B8]', t('notif.empty')));
  } else {
    for (const n of visible.slice(0, 40)) {
      const style = notifStyle(n.kind);
      const item = el(
        'div',
        `px-4 py-3 text-xs space-y-1.5 transition ${n.read ? 'bg-transparent opacity-80' : 'bg-[#D4AF37]/[0.06]'}`,
      );
      const top = el('div', 'flex items-center justify-between gap-2');
      top.append(
        el('span', `px-2 py-0.5 rounded-full border text-[10px] font-bold ${style.cls}`, style.badge),
        el('span', 'text-[10px] font-mono text-[#64748B] whitespace-nowrap', n.createdAtUtc),
      );
      item.append(
        top,
        el('div', 'font-bold text-white flex items-center gap-1.5', n.read ? n.title : `● ${n.title}`),
        el('p', 'text-[#CBD5E1] leading-relaxed', n.message),
      );
      if (!n.read) {
        const markBtn = el(
          'button',
          'text-[10px] font-semibold text-[#F0D98A] hover:underline cursor-pointer pt-0.5',
          t('notif.markRead'),
        );
        markBtn.type = 'button';
        markBtn.addEventListener('click', () => options.onMarkRead(n.id));
        item.appendChild(markBtn);
      }
      body.appendChild(item);
    }
  }
  panel.appendChild(body);
  return panel;
}
