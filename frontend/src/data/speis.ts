import type { components } from "../api/schema";
import type { HomeIcon, IsoDate, Language, LocationKind } from "../ui/model";

type Schemas = components["schemas"];
/** An answer as openapi-fetch types it: it reads a tuple, such as a point, as a plain array. */
type Answer<T> = T extends (infer E)[]
  ? Answer<E>[]
  : T extends object
    ? { [K in keyof T]: Answer<T[K]> }
    : T;
export type ApiMe = Schemas["Me"];
export type ApiAnalyticsConfig = Schemas["AnalyticsEnabled"] | Schemas["AnalyticsDisabled"];
export type ApiForwardingRequest = Schemas["ForwardingRequest"];
export type ApiHousehold = Schemas["HouseholdDetail"];
export type ApiStats = Schemas["Stats"];
export type ApiStock = Schemas["Stock"];
export type ApiFood = Schemas["FoodOut"];
export type ApiCatalog = Schemas["FoodCatalog"];
export type ApiEvent = Schemas["EventOut"];
export type ApiShoppingEntry = Schemas["ShoppingEntry"];
export type ApiTrip = Schemas["Trip"];
export type Alias = Schemas["Alias"];
export type ReceiptLink = Schemas["ReceiptLink"];
export type ApiReceiptShortcutLink = Schemas["ReceiptShortcutLink"];
export type ImportedEbon = Schemas["ImportedEbon"];
export type ApiReceipt = Answer<Schemas["Receipt"]>;
export type ApiReviewedLine = Schemas["ReviewedLine"];
export type ApiMoveReceipt = Schemas["MoveReceipt"];
export type ApiWaitingReceipt = Schemas["WaitingReceiptSummary"];
export type Resolution = Schemas["Known"] | Schemas["Suggested"] | Schemas["Unknown"];
export type Command = Schemas["EventOut"]["command"];
export type CommandResult = Schemas["CommandResult"];
export type Role = Schemas["Member"]["role"];
export type ApiRecipe = Schemas["RecipeOut"];
export type ApiMcpToken = Schemas["McpTokenOut"];
export type ApiMcpTokens = Schemas["McpTokensOut"];
export type ApiMcpTokenCreated = Schemas["McpTokenCreated"];
export type ApiOAuthClientPreview = Schemas["OAuthClientPreview"];
export type ApiOAuthApproveRequest = Schemas["OAuthApproveRequest"];
export type ApiOAuthApproveResponse = Schemas["OAuthApproveResponse"];
export type ApiFirstCheck = Schemas["FirstCheck"];
export type ApiBooking = Schemas["Booking"];
export type ApiCheckOptions = Schemas["CheckOptions"];
export type ApiLotKey = Schemas["LotKey"];

type LaterImpactFields = "spending" | "rescued_foods" | "avoided_items";
/** The later fields are missing in a report the phone cached before an update, and in one the old
 * server answers while a deploy rolls. */
export type ApiImpact = Omit<Schemas["ImpactReport"], LaterImpactFields> &
  Partial<Pick<Schemas["ImpactReport"], LaterImpactFields>>;

/**
 * Everything the app reads from and writes to the server, in the API's own shapes.
 * `map.ts` turns them into the screens' view models. Writes go through the outbox in `sync.ts`.
 */
export interface SpeisData {
  me(): Promise<ApiMe | null>;
  analyticsConfig(): Promise<ApiAnalyticsConfig | null>;
  household(householdId: string): Promise<ApiHousehold>;
  stats(householdId: string): Promise<ApiStats>;
  waste(householdId: string, month: string): Promise<Schemas["WasteLog"]>;
  /** `month` is any day of the last month to report on, this month when left out. */
  impact(householdId: string, range: "month" | "3m" | "year", month?: IsoDate): Promise<ApiImpact>;
  stock(householdId: string): Promise<ApiStock>;
  foods(householdId: string): Promise<ApiCatalog>;
  barcodes(householdId: string): Promise<Alias[]>;
  /** The receipt lines the household linked, the newest first. */
  receiptLinks(householdId: string): Promise<ReceiptLink[]>;
  recipes(householdId: string): Promise<ApiRecipe[]>;
  events(householdId: string, foodId: string): Promise<Schemas["EventPage"]>;
  resolveBarcode(householdId: string, barcode: string): Promise<Resolution>;
  readReceipt(householdId: string, pdf: Blob): Promise<ApiReceipt>;
  readReceiptPhoto(householdId: string, images: Blob[]): Promise<ApiReceipt>;
  /** Null while receipts by email is not set up on this server. */
  autoAdd(id: string, enabled: boolean): Promise<ApiHousehold>;
  imports(id: string): Promise<ImportedEbon[]>;
  reviewImport(id: string, batch: string): Promise<Schemas["Add"][]>;
  correctImport(id: string, batch: string, commands: Command[]): Promise<void>;
  changeImport(id: string, batch: string, action: "dismiss" | "undo"): Promise<void>;
  receiptAddress(householdId: string): Promise<string | null>;
  newReceiptAddress(householdId: string): Promise<string>;
  receiptShortcut(householdId: string): Promise<ApiReceiptShortcutLink>;
  newReceiptShortcut(householdId: string): Promise<ApiReceiptShortcutLink>;
  forwardingRequests(householdId: string): Promise<ApiForwardingRequest[]>;
  forwardingDone(householdId: string, requestId: string): Promise<void>;
  /** The caller's other mailboxes whose mail counts as theirs at the receipt address. */
  receiptMailboxes(householdId: string): Promise<string[]>;
  addReceiptMailbox(householdId: string, address: string): Promise<string[]>;
  removeReceiptMailbox(householdId: string, address: string): Promise<string[]>;
  mcpTokens(householdId: string): Promise<ApiMcpTokens>;
  createMcpToken(
    householdId: string,
    name: string,
    householdIds: string[],
  ): Promise<ApiMcpTokenCreated>;
  setMcpTokenHouseholds(
    householdId: string,
    tokenId: string,
    householdIds: string[],
  ): Promise<void>;
  /** Takes this household off the connection. */
  removeMcpToken(householdId: string, tokenId: string): Promise<void>;
  /** Ends the connection for all its households. */
  disconnectMcpToken(householdId: string, tokenId: string): Promise<void>;
  previewOAuthClient(clientId: string, redirectUri: string): Promise<ApiOAuthClientPreview>;
  approveOAuth(request: ApiOAuthApproveRequest): Promise<ApiOAuthApproveResponse>;
  mailFailures(householdId: string): Promise<Schemas["MailFailure"][]>;
  dismissFailure(householdId: string, id: string): Promise<void>;
  waitingReceipts(householdId: string): Promise<ApiWaitingReceipt[]>;
  moveWaitingReceipt(
    householdId: string,
    receiptId: string,
    destinationId: string,
    review?: Pick<ApiMoveReceipt, "lines" | "opened_by_hand">,
  ): Promise<ApiWaitingReceipt>;
  openWaitingReceipt(householdId: string, receiptId: string): Promise<ApiReceipt>;
  receiptPhoto(householdId: string, receiptId: string, photoId: string): Promise<Blob>;
  throwAwayReceipt(householdId: string, receiptId: string): Promise<void>;
  /** How the member left each line of a collected receipt photo, kept with it for training. */
  reviewCapture(householdId: string, captureId: string, lines: ApiReviewedLine[]): Promise<void>;
  send(householdId: string, commands: Command[], signal?: AbortSignal): Promise<CommandResult[]>;
  /** Starts the caller's shopping trip, or extends it. Needs the network. */
  startTrip(householdId: string): Promise<void>;
  endTrip(householdId: string): Promise<void>;
  updateMembership(householdId: string, changes: Schemas["MembershipUpdate"]): Promise<ApiMe>;
  /** The caller's check before their next shop. Each needs the network. */
  firstCheck(householdId: string): Promise<ApiFirstCheck>;
  bookFirstCheck(householdId: string, booking: ApiBooking): Promise<ApiFirstCheck>;
  cancelFirstCheck(householdId: string): Promise<ApiFirstCheck>;
  /** Asks for one fridge check reminder, or takes it back. Each needs the network. */
  bookCheckReminder(householdId: string, when: Schemas["CheckReminder"]): Promise<ApiMe>;
  cancelCheckReminder(householdId: string): Promise<ApiMe>;
  /** Records that the check's push was opened, and answers the lot it asks about. */
  landFirstCheck(householdId: string, nudgeId: string): Promise<ApiLotKey>;
  createInvite(householdId: string): Promise<Schemas["InviteOut"]>;
  previewInvite(code: string): Promise<Schemas["InvitePreview"]>;
  acceptInvite(code: string): Promise<Schemas["HouseholdSummary"]>;
  setLanguage(language: Language): Promise<void>;
  setMainHousehold(householdId: string): Promise<ApiMe>;
  updateMe(changes: Schemas["MeUpdate"]): Promise<ApiMe>;
  createHousehold(name: string, icon?: HomeIcon): Promise<ApiHousehold>;
  renameHousehold(householdId: string, name: string): Promise<ApiHousehold>;
  setMemberRole(householdId: string, userId: string, role: Role): Promise<ApiHousehold>;
  removeMember(householdId: string, userId: string): Promise<void>;
  addLocation(householdId: string, name: string, kind: LocationKind): Promise<ApiHousehold>;
  renameLocation(householdId: string, locationId: string, name: string): Promise<ApiHousehold>;
  orderLocations(householdId: string, locationIds: string[]): Promise<ApiHousehold>;
  deleteLocation(householdId: string, locationId: string): Promise<ApiHousehold>;
  /** The key a phone signs up for pushes with, or null while push is off on this server. */
  pushKey(): Promise<string | null>;
  signUpForPush(subscription: Schemas["NewSubscription"]): Promise<void>;
  signOffPush(endpoint: string): Promise<void>;
  /** Stops trying once `gaveUp` says so. */
  signOut(gaveUp: AbortSignal): Promise<void>;
  deleteAccount(): Promise<void>;
}
