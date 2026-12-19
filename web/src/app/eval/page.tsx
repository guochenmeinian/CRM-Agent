import { Suspense } from "react";
import Chat from "@/components/chat/Chat";

export default function QuestionsPage() {
  return <Suspense><Chat mode="question" /></Suspense>;
}
