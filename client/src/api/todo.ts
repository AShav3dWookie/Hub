import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { TodayTodoDTO, TodoNotificationAction } from "@logger/shared";
import { api } from "./client.js";
import { useOnlineStatus } from "./localHooks.js";
import { refreshAfterMutation } from "./afterMutation.js";

/**
 * The day's one thing to do, from the hub (`GET /api/todo/today`). Online-only and never queued,
 * like push subscriptions: the hub picks it and records skips, so offline there is no answer
 * and the Today card hides rather than guess.
 */
export const TODAY_TODO_KEY = ["todo-today"];

export function useTodayTodo() {
  const online = useOnlineStatus();
  return useQuery({
    queryKey: TODAY_TODO_KEY,
    queryFn: () => api.get<TodayTodoDTO>("/todo/today"),
    enabled: online,
    retry: false,
    staleTime: 0,
  });
}

/** Done or Skip, as from the notification. Done's tick-off then reaches the replica by sync. */
export function useTodayTodoAction() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ action, itemId }: { action: TodoNotificationAction; itemId: number }) =>
      api.post<TodayTodoDTO>(`/todo/today/${action}`, { itemId }),
    onSuccess: (today) => queryClient.setQueryData(TODAY_TODO_KEY, today),
    onSettled: () => refreshAfterMutation(queryClient),
  });
}
