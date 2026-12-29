// @ts-nocheck
/** Read only visible assistant prose from the supported Chat target snapshot. */
export function assistantMessages(snapshot) {
  const nodes = snapshot?.nodes?.values?.() || [];
  return [...nodes]
    .filter(
      (node) =>
        (node.kind === 'assistant-step' || node.kind === 'assistant') &&
        node.visibility !== 'hidden',
    )
    .map((node) => {
      const data = node.data;
      return {
        id: String(data.turn) + ':' + String(data.step),
        messageId: data.finalNode?.messageId,
        turn: data.turn,
        step: data.step,
        time: data.time,
        complete: data.status !== 'running',
        interrupted: data.status === 'interrupted',
        text: (data.blocks || [])
          .filter((block) => block.kind === 'text')
          .map((block) => block.text || '')
          .join(''),
      };
    })
    .sort((a, b) => a.turn - b.turn || a.step - b.step);
}
/**
 * The assistant is still working on its response: a step is streaming, or a tool it called has not
 * returned. A settled step alone does not mean the response is over.
 */
export function assistantResponding(snapshot) {
  return [...(snapshot?.nodes?.values?.() || [])].some((node) =>
    node.kind === 'assistant-step' || node.kind === 'assistant'
      ? node.visibility !== 'hidden' && node.data?.status === 'running'
      : // DSH adds `kind` to a tool root only when it carries the result.
        node.kind === 'tool-call' && !!node.data?.root && !('kind' in node.data.root),
  );
}
/** Read one prompt from a pending structured question request. */
export function pendingQuestionSpeech(interaction, index = 0) {
  if (!interaction || interaction.kind !== 'question' || !Array.isArray(interaction.questions))
    return '';
  const question = interaction.questions[index]?.question;
  return typeof question === 'string' ? question.trim() : '';
}

export function latestUserSequence(snapshot) {
  return Math.max(
    -1,
    ...[...(snapshot?.nodes?.values?.() || [])]
      .filter((node) => node.kind === 'user' || node.kind === 'steering')
      .map((node) => Number(node.anchorSeq ?? node.data?.seq ?? -1)),
  );
}
export function addressedTurn(messages, messageId) {
  if (messageId == null) return { text: '', ids: [] };
  const addressed = messages.find(
    (message) => message.messageId != null && String(message.messageId) === String(messageId),
  );
  if (!addressed) return { text: '', ids: [] };
  const turn = messages
    .filter((message) => message.turn === addressed.turn)
    .sort((a, b) => a.step - b.step);
  return {
    text: turn
      .map((message) => message.text)
      .filter((text) => text.trim())
      .join('\n\n'),
    id: addressed.id,
  };
}
