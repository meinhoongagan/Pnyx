import { useState, useEffect, useCallback, useRef } from 'react';

import { toast } from 'sonner';
import Analytics from '@/lib/analytics';

export function useTemplates() {
  const [availableTemplates, setAvailableTemplates] = useState<Array<{
    id: string;
    name: string;
    description: string;
  }>>([]);
  const [selectedTemplate, setSelectedTemplate] = useState<string>('auto');
  const [templateChanged, setTemplateChanged] = useState<boolean>(false);
  const previousTemplateRef = useRef<string | null>(null);
  const [userTemplate, setUserTemplateState] = useState<string>('');

  // Fetch available templates on mount
  useEffect(() => {
    const templates = [
      { id: 'auto', name: 'Auto-Structure', description: 'AI picks the best structure for this meeting type' },
      { id: 'standard_meeting', name: 'Standard Meeting', description: 'Structured summary with decisions, actions, and discussion topics' },
      { id: 'daily_standup', name: 'Daily Standup', description: 'Concise update on progress, plans, and blockers' },
      { id: 'brainstorming', name: 'Brainstorming', description: 'Capture ideas, selected direction, and next steps' },
      { id: 'interview', name: 'Interview', description: 'Candidate assessment and hiring recommendation' },
      { id: 'project_kickoff', name: 'Project Kickoff', description: 'Scope, decisions, risks, and milestones' },
      { id: 'custom', name: 'Custom Template...', description: 'Define your own notes structure' },
    ];
    setAvailableTemplates(templates);
  }, []);

  // Handle template selection - triggers regeneration
  const handleTemplateSelection = useCallback((templateId: string, templateName: string) => {
    // Only trigger change if actually different
    if (templateId !== selectedTemplate) {
      const previousTemplate = selectedTemplate;
      previousTemplateRef.current = previousTemplate;
      setSelectedTemplate(templateId);
      setTemplateChanged(true);
      // Save template preference to localStorage for future meetings
      localStorage.setItem('selectedTemplate', templateId);
      toast.info('Regenerating notes with new template...', {
        description: `Using "${templateName}" template`,
      });
      Analytics.trackFeatureUsed('template_selected');
      Analytics.trackNotesTemplateSwitched(previousTemplate, templateId, {
        new_template_name: templateName,
      });
    }
  }, [selectedTemplate]);

  // Reset template changed flag after it's been consumed
  const acknowledgeTemplateChange = useCallback(() => {
    setTemplateChanged(false);
  }, []);

  // Persist custom template text to localStorage
  const setUserTemplate = useCallback((template: string) => {
    setUserTemplateState(template);
    if (template) {
      localStorage.setItem('userNotesTemplate', template);
    } else {
      localStorage.removeItem('userNotesTemplate');
    }
  }, []);

  // Load template preference from localStorage on mount
  useEffect(() => {
    const savedTemplate = localStorage.getItem('selectedTemplate');
    if (savedTemplate) {
      setSelectedTemplate(savedTemplate);
    } else {
      setSelectedTemplate('auto');
    }
    const savedUserTemplate = localStorage.getItem('userNotesTemplate');
    if (savedUserTemplate) {
      setUserTemplateState(savedUserTemplate);
    }
  }, []);

  return {
    availableTemplates,
    selectedTemplate,
    handleTemplateSelection,
    templateChanged,
    acknowledgeTemplateChange,
    userTemplate,
    setUserTemplate,
  };
}
