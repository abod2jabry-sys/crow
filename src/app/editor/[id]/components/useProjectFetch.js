"use client";
import { useCallback } from "react";

export default function useProjectFetch(projectId) {
  const refreshProject = useCallback(() => {
    return fetch(`/api/project?id=${projectId}`).then(r => r.json());
  }, [projectId]);

  return { refreshProject };
}
