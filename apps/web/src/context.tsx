import { createContext, useContext } from 'react';
import type { Organization } from './api';

export const WorkspaceContext = createContext<{
  organization: Organization | null;
  organizations: Organization[];
  selectOrganization: (id: string) => void;
  refreshOrganizations: () => Promise<void>;
} | null>(null);
export function useWorkspace() {
  const value = useContext(WorkspaceContext);
  if (!value) throw new Error('Workspace context is required');
  return value;
}
