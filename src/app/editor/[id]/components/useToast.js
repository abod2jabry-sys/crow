"use client";
// useToast — واجهة توافق فقط. الإشعارات صارت نظاماً واحداً للموقع كلّه:
//   المنطق  → src/lib/notify.js
//   الرسم   → src/app/components/Notifications.jsx (مثبَّت في layout مرّة واحدة)
//
// أُبقيت بنفس شكلها القديم (success/error/info/warning/ToastContainer) حتى لا
// تتغيّر ١١ ملفاً في المحرّر. ToastContainer صار بلا رسم — لو رسم لصارت عندنا
// حاويتان بنفس الكلاس فتظهر الإشعارات مرّتين.
import { useMemo } from "react";
import { notify } from "@/lib/notify";

const NOOP_CONTAINER = () => null;

export default function useToast() {
  return useMemo(() => ({
    success: notify.success,
    error: notify.error,
    info: notify.info,
    warning: notify.warning,
    confirm: notify.confirm,
    prompt: notify.prompt,
    ToastContainer: NOOP_CONTAINER,
  }), []);
}
