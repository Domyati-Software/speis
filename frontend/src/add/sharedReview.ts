/** A tap during OCR queues a save. Only a confirmed save may bypass review. */
export async function finishSharedReview<T>(
  review: T,
  later: boolean,
  park: (value: T) => Promise<boolean>,
  show: (value: T) => void,
  saved: () => void,
) {
  if (later && (await park(review))) saved();
  else show(review);
}
