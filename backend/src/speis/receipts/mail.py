"""Receipt mail: household addresses and what a mail carries. Pure: no database, no network."""

import html
import re
import secrets
from dataclasses import dataclass
from email.message import EmailMessage
from email.utils import getaddresses, parseaddr

from speis.households.invites import ALPHABET

ADDRESS_PREFIX = "bon-"
# 60 bits: no one finds an address by guessing, and it still fits on one line of a phone.
ADDRESS_LENGTH = 12


def new_address() -> str:
    """The local part of a household's receipt address, such as `bon-k7m2xq4hd9wc`."""
    return ADDRESS_PREFIX + "".join(secrets.choice(ALPHABET.lower()) for _ in range(ADDRESS_LENGTH))


# An address as Speis finds it in a mail and takes it from a member.
ADDRESS_PATTERN = r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+"
_ADDRESS = re.compile(ADDRESS_PATTERN)

MAX_ATTACHMENTS = 3
# Cloudflare Email Routing checks SPF, DKIM, and DMARC and prepends its results as the first
# Authentication-Results field. Later fields came with the mail and prove nothing.
AUTHSERV_ID = "mx.cloudflare.net"
# One piece of an Authentication-Results field: a quoted string, a parenthesis of a comment, a
# `;` between statements, or a run of other characters. A quoted string is one piece, so a `;`,
# a space, or a parenthesis inside it, such as in a quoted `smtp.mailfrom`, splits nothing.
_LEXEME = re.compile(
    r'"(?P<quoted>(?:[^"\\]|\\.)*)"|(?P<paren>[()])|(?P<semicolon>;)|(?P<bare>[^\s;"()]+)'
)
_ESCAPED = re.compile(r"\\(.)")


def recipient_domain(recipient: str) -> str:
    """`bon.speis.example` for `Bon-K7M2XQ4HD9WC@Bon.Speis.Example`, empty without an `@`."""
    return parseaddr(recipient)[1].lower().rpartition("@")[2]


def recipient_local_part(recipient: str, domain: str) -> str | None:
    """`bon-k7m2xq4hd9wc` for `Bon-K7M2XQ4HD9WC@bon.speis.example`, None for another domain."""
    local, at, _ = parseaddr(recipient)[1].lower().rpartition("@")
    return local if at and recipient_domain(recipient) == domain else None


def receipt_pdfs(message: EmailMessage) -> list[bytes]:
    """The first MAX_ATTACHMENTS PDFs anywhere in the mail, forwarded mails included."""
    pdfs: list[bytes] = []
    for part in message.walk():
        is_pdf = part.get_content_type() == "application/pdf" or (
            part.get_filename() or ""
        ).lower().endswith(".pdf")
        content = part.get_payload(decode=True) if is_pdf and not part.is_multipart() else None
        if isinstance(content, bytes) and content:
            pdfs.append(content)
            if len(pdfs) == MAX_ATTACHMENTS:
                break
    return pdfs


def verified_senders(message: EmailMessage, envelope_from: str) -> set[str]:
    """The lower-case addresses Cloudflare vouches sent this mail: the header From with a
    passing DMARC, or DKIM signed by its domain, and the envelope sender with a passing SPF.
    Cloudflare checks the HELO name too, as `spf=… smtp.helo=…`; only the result for
    `smtp.mailfrom` speaks for the envelope."""
    results = _cloudflare_results(message)
    senders: set[str] = set()
    from_headers = message.get_all("From") or []
    addresses = getaddresses([str(h) for h in from_headers]) if len(from_headers) == 1 else []
    header_from = addresses[0][1].lower() if len(addresses) == 1 else ""
    domain = header_from.rpartition("@")[2]
    if "@" in header_from and any(
        (method == "dmarc" and result == "pass" and props.get("header.from", domain) == domain)
        or (method == "dkim" and result == "pass" and props.get("header.d") == domain)
        for method, result, props in results
    ):
        senders.add(header_from)
    envelope = parseaddr(envelope_from)[1].lower()
    if "@" in envelope and any(
        method == "spf" and result == "pass" and props.get("smtp.mailfrom") == envelope
        for method, result, props in results
    ):
        senders.add(forwarding_mailbox(envelope))
    return senders


# The tags a mail service puts after `+` in the envelope sender when a mailbox forwards a mail
# automatically: Gmail's `anna+caf_=bon-…=bon.speis.example@gmail.com`, and Microsoft's Sender
# Rewriting Scheme `anna+SRS=44ldt=IX=rewe.de=ebon@outlook.com` (Outlook.com, Hotmail, and
# Microsoft 365). The service sends with this envelope only for the mailbox before the `+`.
FORWARDING_TAGS = ("caf_=", "srs=")


def forwarding_mailbox(envelope: str) -> str:
    """`anna@gmail.com` for an automatic forward from that mailbox, the envelope as it is
    otherwise."""
    local, _, domain = envelope.rpartition("@")
    mailbox, plus, tag = local.partition("+")
    return f"{mailbox}@{domain}" if plus and tag.startswith(FORWARDING_TAGS) else envelope


@dataclass(frozen=True)
class ForwardingService:
    """A mail service that asks the receipt address to confirm before a member's mailbox
    forwards to it. Outlook.com and Hotmail forward without asking."""

    name: str
    # The name people know the service by.
    label: str
    # The confirmation's header From, which Cloudflare must vouch for.
    sender: re.Pattern[str]
    link: re.Pattern[str]
    # The code that the service's settings page takes instead of the link.
    code: re.Pattern[str] | None = None


FORWARDING_SERVICES = (
    ForwardingService(
        "gmail",
        "Gmail",
        sender=re.compile(r"forwarding-noreply@google\.com"),
        link=re.compile(r"https://mail(?:-settings)?\.google\.com/mail/[^\s<>\"']*vf-[^\s<>\"']+"),
        code=re.compile(r"\(#(\d{6,})\)"),
    ),
    ForwardingService(
        "yahoo",
        "Yahoo",
        # Yahoo's own senders only: any address of yahoo-inc.com, and no-reply on yahoo.com.
        sender=re.compile(
            r"[^@\s]+@(?:[a-z0-9-]+\.)*yahoo-inc\.com|no-?reply@(?:[a-z0-9-]+\.)*yahoo\.com"
        ),
        link=re.compile(
            r"https://(?:[a-z0-9-]+\.)*yahoo\.com/[^\s<>\"']*(?:verif|confirm)[^\s<>\"']*",
            re.IGNORECASE,
        ),
    ),
)


SERVICE_LABELS = {service.name: service.label for service in FORWARDING_SERVICES}


@dataclass(frozen=True)
class ForwardingConfirmation:
    service: str
    requester: str
    link: str
    code: str | None


def forwarding_confirmation(
    message: EmailMessage, senders: set[str], members: set[str]
) -> ForwardingConfirmation | None:
    """The link that lets a member's mailbox forward to the receipt address, from a mail
    service's confirmation that Cloudflare vouches for and that names the member's address."""
    subject = str(message.get("Subject", ""))
    text = f"{subject}\n{_text(message)}"
    named = {address.lower() for address in _ADDRESS.findall(text)}
    for service in FORWARDING_SERVICES:
        if not any(service.sender.fullmatch(sender) for sender in senders):
            continue
        link = service.link.search(text)
        requester = min(named & members, default=None)
        if link is None or requester is None:
            return None
        code = service.code.search(subject) if service.code else None
        return ForwardingConfirmation(
            service.name, requester, link.group(0), code.group(1) if code else None
        )
    return None


def _text(message: EmailMessage) -> str:
    """The plain text of the mail, or its HTML when it has no plain text, entities decoded."""
    body = message.get_body(preferencelist=("plain", "html"))
    content = body.get_content() if body is not None else ""
    return html.unescape(content) if isinstance(content, str) else ""


def _cloudflare_results(message: EmailMessage) -> list[tuple[str, str, dict[str, str]]]:
    """Each `method=result` of Cloudflare's Authentication-Results field (RFC 8601) with its
    lower-case properties, such as `("dkim", "pass", {"header.d": "example.com"})`."""
    fields = message.get_all("Authentication-Results") or []
    if not fields:
        return []
    authserv_id, *statements = _statements(str(fields[0]).lower())
    if authserv_id[:1] != [AUTHSERV_ID]:
        return []
    results: list[tuple[str, str, dict[str, str]]] = []
    for statement in statements:
        if not statement or "=" not in statement[0]:
            continue
        method, _, result = statement[0].partition("=")
        props = {key: value for key, _, value in (word.partition("=") for word in statement[1:])}
        results.append((method, result, props))
    return results


def _statements(field: str) -> list[list[str]]:
    """The words of each `;`-separated statement, without comments. Quoted strings lose their
    quotes and escapes and join the pieces they touch: Cloudflare quotes the envelope of a Gmail
    forward, `smtp.mailfrom="anna+caf_=bon-…@gmail.com"`, since it holds a `=`."""
    statements: list[list[str]] = [[]]
    depth = 0
    word_end = -1
    for lexeme in _LEXEME.finditer(field):
        if lexeme["paren"]:
            depth = max(depth + (1 if lexeme["paren"] == "(" else -1), 0)
        elif depth:
            continue
        elif lexeme["semicolon"]:
            statements.append([])
        else:
            quoted = lexeme["quoted"]
            piece = _ESCAPED.sub(r"\1", quoted) if quoted is not None else lexeme["bare"]
            words = statements[-1]
            if words and lexeme.start() == word_end:
                words[-1] += piece
            else:
                words.append(piece)
            word_end = lexeme.end()
    return statements
