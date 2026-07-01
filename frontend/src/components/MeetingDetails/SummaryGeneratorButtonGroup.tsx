"use client";

import { ModelConfig, ModelSettingsModal } from '@/components/ModelSettingsModal';
import {
  Dialog,
  DialogContent,
  DialogTrigger,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog"
import { VisuallyHidden } from "@/components/ui/visually-hidden"
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Sparkles, Loader2, FileText, Check, ChevronDown, Pencil, X } from 'lucide-react';
import Analytics from '@/lib/analytics';
import { toast } from 'sonner';
import { useState, useRef } from 'react';

interface SummaryGeneratorButtonGroupProps {
  modelConfig: ModelConfig;
  setModelConfig: (config: ModelConfig | ((prev: ModelConfig) => ModelConfig)) => void;
  onSaveModelConfig: (config?: ModelConfig) => Promise<void>;
  onGenerateSummary: (customPrompt: string) => Promise<void>;
  summaryStatus: 'idle' | 'processing' | 'summarizing' | 'regenerating' | 'completed' | 'error';
  availableTemplates: Array<{ id: string, name: string, description: string }>;
  selectedTemplate: string;
  onTemplateSelect: (templateId: string, templateName: string) => void;
  userTemplate?: string;
  onUserTemplateChange?: (template: string) => void;
  hasTranscripts?: boolean;
  isModelConfigLoading?: boolean;
  isDiarizedAvailable?: boolean;
  onRegenerateWithDiarized?: () => Promise<void>;
}

export function SummaryGeneratorButtonGroup({
  modelConfig,
  setModelConfig,
  onSaveModelConfig,
  onGenerateSummary,
  summaryStatus,
  availableTemplates,
  selectedTemplate,
  onTemplateSelect,
  userTemplate,
  onUserTemplateChange,
  hasTranscripts = true,
  isModelConfigLoading = false,
  isDiarizedAvailable = false,
  onRegenerateWithDiarized
}: SummaryGeneratorButtonGroupProps) {
  const [isCheckingModels, setIsCheckingModels] = useState(false);
  const [settingsDialogOpen, setSettingsDialogOpen] = useState(false);
  const [templateDialogOpen, setTemplateDialogOpen] = useState(false);
  const [draftTemplate, setDraftTemplate] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  if (!hasTranscripts) {
    return null;
  }

  const checkOllamaModelsAndGenerate = async () => {
    // Only check for Ollama provider
    // Also skip check if provider is gemini (redundant but safe)
    if (modelConfig.provider !== 'ollama') {
      onGenerateSummary('');
      return;
    }

    setIsCheckingModels(true);
    try {
      const endpoint = modelConfig.ollamaEndpoint || 'http://localhost:11434';

      // Use direct fetch to Ollama
      const response = await fetch(`${endpoint}/api/tags`);
      if (!response.ok) throw new Error('Failed to reach Ollama');

      const data = await response.json();
      const models = data.models || [];

      if (!models || models.length === 0) {
        // No models available, show message and open settings
        toast.error(
          'No Ollama models found. Please download gemma2:2b from Model Settings.',
          { duration: 5000 }
        );
        setSettingsDialogOpen(true);
        return;
      }

      // Models are available, proceed with generation
      onGenerateSummary('');
    } catch (error) {
      console.error('Error checking Ollama models:', error);
      toast.error(
        'Failed to check Ollama models. Please check if Ollama is running.',
        { duration: 5000 }
      );
      setSettingsDialogOpen(true);
    } finally {
      setIsCheckingModels(false);
    }
  };

  return (
    <ButtonGroup>
      {/* Generate Summary button or dropdown */}
      {onRegenerateWithDiarized ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="outline"
              size="sm"
              className="bg-gradient-to-r from-blue-50 to-purple-50 hover:from-blue-100 hover:to-purple-100 border-blue-200 xl:px-4"
              disabled={summaryStatus === 'processing' || isCheckingModels || isModelConfigLoading}
              title={
                isModelConfigLoading
                  ? 'Loading model configuration...'
                  : summaryStatus === 'processing'
                    ? 'Generating summary...'
                    : isCheckingModels
                      ? 'Checking models...'
                      : 'Generate AI Summary'
              }
            >
              {summaryStatus === 'processing' || isCheckingModels || isModelConfigLoading ? (
                <>
                  <Loader2 className="animate-spin xl:mr-2" size={18} />
                  <span className="hidden xl:inline">Processing...</span>
                </>
              ) : (
                <>
                  <Sparkles className="xl:mr-2" size={18} />
                  <span className="hidden lg:inline xl:inline">Generate Note</span>
                  <ChevronDown className="ml-2 h-4 w-4" />
                </>
              )}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuItem
              onClick={() => {
                Analytics.trackButtonClick('generate_summary', 'meeting_details');
                checkOllamaModelsAndGenerate();
              }}
            >
              Generate Note (Standard)
            </DropdownMenuItem>
            {/* Generate Note (Diarized) disabled for v1 */}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <Button
          variant="outline"
          size="sm"
          className="bg-gradient-to-r from-blue-50 to-purple-50 hover:from-blue-100 hover:to-purple-100 border-blue-200 xl:px-4"
          onClick={() => {
            Analytics.trackButtonClick('generate_summary', 'meeting_details');
            checkOllamaModelsAndGenerate();
          }}
          disabled={summaryStatus === 'processing' || isCheckingModels || isModelConfigLoading}
          title={
            isModelConfigLoading
              ? 'Loading model configuration...'
              : summaryStatus === 'processing'
                ? 'Generating summary...'
                : isCheckingModels
                  ? 'Checking models...'
                  : 'Generate AI Summary'
          }
        >
          {summaryStatus === 'processing' || isCheckingModels || isModelConfigLoading ? (
            <>
              <Loader2 className="animate-spin xl:mr-2" size={18} />
              <span className="hidden xl:inline">Processing...</span>
            </>
          ) : (
            <>
              <Sparkles className="xl:mr-2" size={18} />
              <span className="hidden lg:inline xl:inline">Generate Note</span>
            </>
          )}
        </Button>
      )}

      {/* Template selector dropdown */}
      {availableTemplates.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="outline"
              size="sm"
              title={selectedTemplate === 'custom' && userTemplate ? 'Custom template active' : 'Select notes template'}
              className={selectedTemplate === 'custom' && userTemplate ? 'border-blue-400 bg-blue-50' : ''}
            >
              <FileText className="h-4 w-4" />
              <span className="hidden lg:inline ml-1">
                {selectedTemplate === 'custom' && userTemplate
                  ? 'Custom'
                  : (availableTemplates.find(t => t.id === selectedTemplate)?.name ?? 'Template')}
              </span>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {availableTemplates.map((template) => (
              <DropdownMenuItem
                key={template.id}
                onClick={() => {
                  Analytics.trackFeatureUsed('summary_template_selected');
                  if (template.id === 'custom') {
                    setDraftTemplate(userTemplate || '');
                    setTemplateDialogOpen(true);
                  } else {
                    onTemplateSelect(template.id, template.name);
                  }
                }}
                title={template.description}
                className="flex items-center justify-between gap-2"
              >
                <span>{template.name}</span>
                {selectedTemplate === template.id && template.id !== 'custom' && (
                  <Check className="h-4 w-4 text-green-600" />
                )}
                {template.id === 'custom' && userTemplate && (
                  <Pencil className="h-4 w-4 text-blue-500" />
                )}
              </DropdownMenuItem>
            ))}
            {selectedTemplate === 'custom' && userTemplate && (
              <DropdownMenuItem
                onClick={() => {
                  onUserTemplateChange?.('');
                  onTemplateSelect('auto', 'Auto-Structure');
                  toast.info('Custom template cleared');
                }}
                className="flex items-center gap-2 text-red-600"
              >
                <X className="h-4 w-4" />
                <span>Clear custom template</span>
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}

      {/* Custom Template Editor Dialog */}
      <Dialog open={templateDialogOpen} onOpenChange={setTemplateDialogOpen}>
        <DialogContent className="max-w-2xl">
          <DialogTitle>Custom Notes Template</DialogTitle>
          <DialogDescription>
            Define the structure you want for your meeting notes. The AI will follow your layout exactly.
            Leave blank to let Pnyx auto-structure based on meeting type.
          </DialogDescription>
          <textarea
            ref={textareaRef}
            className="w-full h-64 p-3 mt-2 border rounded-md text-sm font-mono resize-y focus:outline-none focus:ring-2 focus:ring-blue-400"
            placeholder={`Example:\n\n## Summary\n[2-3 sentences]\n\n## Key Decisions\n- Decision + why\n\n## Action Items\n- [ ] Task — Owner — Due date\n\n## Open Questions\n- Question that needs follow-up`}
            value={draftTemplate}
            onChange={(e) => setDraftTemplate(e.target.value)}
          />
          <div className="flex justify-end gap-2 mt-4">
            <Button variant="outline" onClick={() => setTemplateDialogOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => {
                const trimmed = draftTemplate.trim();
                onUserTemplateChange?.(trimmed);
                if (trimmed) {
                  onTemplateSelect('custom', 'Custom Template');
                  toast.success('Custom template saved — click Generate Note to apply it');
                } else {
                  onTemplateSelect('auto', 'Auto-Structure');
                  toast.info('No template set — using Auto-Structure');
                }
                setTemplateDialogOpen(false);
              }}
              className="bg-blue-600 hover:bg-blue-700 text-white"
            >
              Apply Template
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </ButtonGroup>
  );
}
