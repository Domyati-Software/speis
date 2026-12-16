"""Uploads to a Cloudflare R2 bucket through its S3 API, signed with AWS Signature Version 4."""

import hashlib
import hmac
from collections.abc import Mapping
from datetime import UTC, datetime
from urllib.parse import quote, urlsplit

import httpx

# R2 takes any region name and documents `auto`.
REGION = "auto"


def _hmac(key: bytes, text: str) -> bytes:
    return hmac.new(key, text.encode(), hashlib.sha256).digest()


def authorization(
    method: str,
    host: str,
    path: str,
    headers: Mapping[str, str],
    payload_hash: str,
    region: str,
    access_key: str,
    secret_key: str,
) -> str:
    """The `Authorization` header for an S3 request without a query string. `headers` are the
    headers to sign besides `host`, with `x-amz-date` and `x-amz-content-sha256` among them."""
    signed = {"host": host, **{name.lower(): value.strip() for name, value in headers.items()}}
    names = sorted(signed)
    amz_date = signed["x-amz-date"]
    canonical = "\n".join(
        [
            method,
            quote(path, safe="/~"),
            "",
            *(f"{name}:{signed[name]}" for name in names),
            "",
            ";".join(names),
            payload_hash,
        ]
    )
    scope = f"{amz_date[:8]}/{region}/s3/aws4_request"
    to_sign = "\n".join(
        ["AWS4-HMAC-SHA256", amz_date, scope, hashlib.sha256(canonical.encode()).hexdigest()]
    )
    key = f"AWS4{secret_key}".encode()
    for part in (amz_date[:8], region, "s3", "aws4_request"):
        key = _hmac(key, part)
    signature = hmac.new(key, to_sign.encode(), hashlib.sha256).hexdigest()
    return (
        f"AWS4-HMAC-SHA256 Credential={access_key}/{scope}, "
        f"SignedHeaders={';'.join(names)}, Signature={signature}"
    )


class R2Bucket:
    """`endpoint` is the account's S3 endpoint, `https://<account id>.r2.cloudflarestorage.com`."""

    def __init__(
        self,
        client: httpx.AsyncClient,
        endpoint: str,
        bucket: str,
        access_key: str,
        secret_key: str,
    ) -> None:
        self._client = client
        self._endpoint = endpoint
        self._host = urlsplit(endpoint).netloc
        self._bucket = bucket
        self._access_key = access_key
        self._secret_key = secret_key

    async def put(self, key: str, body: bytes, content_type: str) -> None:
        """Writes the object, replacing one with the same key."""
        path = f"/{self._bucket}/{key}"
        payload_hash = hashlib.sha256(body).hexdigest()
        headers = {
            "content-type": content_type,
            "x-amz-content-sha256": payload_hash,
            "x-amz-date": datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ"),
        }
        headers["authorization"] = authorization(
            "PUT",
            self._host,
            path,
            headers,
            payload_hash,
            REGION,
            self._access_key,
            self._secret_key,
        )
        response = await self._client.put(
            f"{self._endpoint}{quote(path, safe='/~')}", content=body, headers=headers
        )
        response.raise_for_status()
