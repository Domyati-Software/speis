"""Uploads to R2 are signed as AWS Signature Version 4 requires: the examples in the S3 docs
sign to the signatures printed there."""

import hashlib

import httpx
import respx

from speis.receipts.r2 import R2Bucket, authorization

ACCESS_KEY = "AKIAIOSFODNN7EXAMPLE"
SECRET_KEY = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"
HOST = "examplebucket.s3.amazonaws.com"
EMPTY = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"


def test_the_get_object_example_signs_as_documented() -> None:
    headers = {
        "range": "bytes=0-9",
        "x-amz-content-sha256": EMPTY,
        "x-amz-date": "20130524T000000Z",
    }
    signed = authorization(
        "GET", HOST, "/test.txt", headers, EMPTY, "us-east-1", ACCESS_KEY, SECRET_KEY
    )
    assert signed == (
        "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, "
        "SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, "
        "Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41"
    )


def test_the_put_object_example_signs_as_documented() -> None:
    body = hashlib.sha256(b"Welcome to Amazon S3.").hexdigest()
    headers = {
        "date": "Fri, 24 May 2013 00:00:00 GMT",
        "x-amz-content-sha256": body,
        "x-amz-date": "20130524T000000Z",
        "x-amz-storage-class": "REDUCED_REDUNDANCY",
    }
    signed = authorization(
        "PUT", HOST, "/test$file.text", headers, body, "us-east-1", ACCESS_KEY, SECRET_KEY
    )
    assert signed.endswith(
        "Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd"
    )


async def test_put_writes_the_object_under_the_bucket(respx_mock: respx.Router) -> None:
    route = respx_mock.put("https://acct.r2.cloudflarestorage.com/speis/receipts/a b/1.jpg")
    route.respond(200)
    async with httpx.AsyncClient() as client:
        bucket = R2Bucket(client, "https://acct.r2.cloudflarestorage.com", "speis", "id", "secret")
        await bucket.put("receipts/a b/1.jpg", b"jpeg", "image/jpeg")

    request = route.calls.last.request
    assert request.content == b"jpeg"
    assert request.headers["content-type"] == "image/jpeg"
    assert request.headers["x-amz-content-sha256"] == hashlib.sha256(b"jpeg").hexdigest()
    assert request.headers["authorization"].startswith("AWS4-HMAC-SHA256 Credential=id/")
    assert "/auto/s3/aws4_request" in request.headers["authorization"]
