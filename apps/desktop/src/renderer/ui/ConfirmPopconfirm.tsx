import { Popconfirm, type PopconfirmProps } from '@skylight-f/tl-design';

/** 删除操作共用的轻量气泡确认；弹窗内的气泡挂回模态根，保留焦点和可访问范围。 */
export function ConfirmPopconfirm({ getPopupContainer, overlayClassName, ...props }: PopconfirmProps) {
  return (
    <Popconfirm
      okType="danger"
      placement="topRight"
      overlayClassName={['astra-confirm-popconfirm', overlayClassName].filter(Boolean).join(' ')}
      getPopupContainer={getPopupContainer ?? ((trigger) => trigger.closest<HTMLElement>('.astra-modal-portal-root') ?? trigger.ownerDocument.body)}
      {...props}
    />
  );
}
