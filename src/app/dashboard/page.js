// كانت لوحة ديكور ببيانات ثابتة — استُبدلت بصفحة الحساب الحقيقية.
import { redirect } from "next/navigation";

export default function DashboardPage() {
  redirect("/account");
}
