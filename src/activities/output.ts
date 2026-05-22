import type { ApprovalRequest, ConversationItem } from "../domain/types";

export async function emitOutput(event: ConversationItem | ApprovalRequest): Promise<void> {
    console.log(JSON.stringify(event, null, 2));
}
