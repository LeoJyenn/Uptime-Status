import { Modal } from '@/components/ui/MotionOverlays';
import { Button, ModalBody, ModalContent, ModalFooter, ModalHeader } from '@heroui/react';

/** Shared confirmation dialog for destructive admin actions. */
export function ConfirmDialog({
  isOpen,
  title,
  description,
  confirmLabel,
  cancelLabel,
  busy = false,
  onConfirm,
  onClose,
}: {
  isOpen: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel: string;
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
      size="sm"
      isDismissable={!busy}
      isKeyboardDismissDisabled={busy}
    >
      <ModalContent className="bg-[var(--polaris-card)] text-[var(--polaris-ink)]">
        <ModalHeader className="text-[15px] font-semibold">{title}</ModalHeader>
        <ModalBody>
          <p className="text-[13px] leading-relaxed text-[var(--polaris-ink-2)]">{description}</p>
        </ModalBody>
        <ModalFooter>
          <Button variant="bordered" size="sm" isDisabled={busy} onPress={onClose}>{cancelLabel}</Button>
          <Button color="danger" size="sm" isLoading={busy} onPress={onConfirm}>{confirmLabel}</Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
