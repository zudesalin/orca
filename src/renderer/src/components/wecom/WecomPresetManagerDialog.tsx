// Edits the reply presets that shape AI suggestions; every change is saved to this machine's storage.
import { Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/class-names'
import { WECOM_COPY } from './wecom-copy'
import {
  addWecomReplyPreset,
  changeWecomReplyPreset,
  deleteWecomReplyPreset
} from './wecom-draft-ai-actions'
import { useWecomDraftsStore } from './wecom-drafts-store'

export function WecomPresetManagerDialog({
  open,
  onOpenChange
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}): React.JSX.Element {
  const replyPresets = useWecomDraftsStore((state) => state.replyPresets)
  const selectedPresetId = useWecomDraftsStore((state) => state.selectedPresetId)
  const canDelete = replyPresets.length > 1
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>{WECOM_COPY.presetManagerTitle}</DialogTitle>
          <DialogDescription>{WECOM_COPY.presetManagerHint}</DialogDescription>
        </DialogHeader>
        <div className="scrollbar-sleek flex max-h-[50vh] flex-col gap-2 overflow-y-auto pr-1">
          {replyPresets.map((preset) => (
            <div
              key={preset.id}
              data-wecom-preset={preset.id}
              className={cn(
                'flex flex-col gap-1.5 rounded-md border p-2',
                preset.id === selectedPresetId ? 'border-ring' : 'border-border'
              )}
            >
              <div className="flex items-center gap-1.5">
                <Input
                  aria-label={WECOM_COPY.presetNameField}
                  placeholder={WECOM_COPY.presetNamePlaceholder}
                  value={preset.name}
                  maxLength={40}
                  onChange={(event) =>
                    changeWecomReplyPreset(preset.id, { name: event.target.value })
                  }
                />
                <Button
                  type="button"
                  variant="ghost-muted-destructive"
                  size="icon-xs"
                  disabled={!canDelete}
                  aria-label={WECOM_COPY.deletePreset}
                  title={canDelete ? WECOM_COPY.deletePreset : WECOM_COPY.presetMinOne}
                  onClick={() => deleteWecomReplyPreset(preset.id)}
                >
                  <Trash2 />
                </Button>
              </div>
              <Textarea
                aria-label={WECOM_COPY.presetInstructionField}
                placeholder={WECOM_COPY.presetInstructionPlaceholder}
                className="min-h-20 resize-y"
                value={preset.instruction}
                maxLength={4000}
                onChange={(event) =>
                  changeWecomReplyPreset(preset.id, { instruction: event.target.value })
                }
              />
            </div>
          ))}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" size="sm" onClick={() => addWecomReplyPreset()}>
            <Plus />
            {WECOM_COPY.addPreset}
          </Button>
          <Button type="button" size="sm" onClick={() => onOpenChange(false)}>
            {WECOM_COPY.presetDone}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
