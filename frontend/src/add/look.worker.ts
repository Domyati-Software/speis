import { findReceipt, type Pixels } from "../scanner/findReceipt";

/** Finds the receipt in a small video frame away from the page, so the camera stays smooth on a
 * slow phone. */
addEventListener("message", (event: MessageEvent<Pixels>) => {
  postMessage(findReceipt(event.data));
});
