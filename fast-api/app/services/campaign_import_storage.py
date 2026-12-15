from pathlib import Path

import boto3
from starlette.concurrency import run_in_threadpool

from ..core.config import required, setting


def _client():
    options = {}
    endpoint = setting("CAMPAIGN_OBJECT_ENDPOINT")
    region = setting("CAMPAIGN_OBJECT_REGION")
    if endpoint:
        options["endpoint_url"] = endpoint
    if region:
        options["region_name"] = region
    return boto3.client("s3", **options)


def bucket() -> str:
    return required("CAMPAIGN_OBJECT_BUCKET")


async def presigned_upload(object_key: str, content_type: str) -> str:
    return await run_in_threadpool(
        _client().generate_presigned_url,
        "put_object",
        Params={"Bucket": bucket(), "Key": object_key, "ContentType": content_type},
        ExpiresIn=900,
    )


async def object_size(object_key: str) -> int:
    result = await run_in_threadpool(_client().head_object, Bucket=bucket(), Key=object_key)
    return int(result["ContentLength"])


async def freeze_upload(object_key: str) -> str:
    """Copy a mutable presigned-upload key to the immutable worker namespace."""
    if not object_key.startswith("campaign-imports/"):
        raise ValueError("Unexpected campaign import object key.")
    frozen_key = object_key.replace("campaign-imports/", "campaign-imports-ready/", 1)
    client = _client()
    await run_in_threadpool(
        client.copy_object,
        Bucket=bucket(),
        Key=frozen_key,
        CopySource={"Bucket": bucket(), "Key": object_key},
    )
    await run_in_threadpool(client.delete_object, Bucket=bucket(), Key=object_key)
    return frozen_key


async def download(object_key: str, path: Path) -> None:
    await run_in_threadpool(_client().download_file, bucket(), object_key, str(path))


async def delete(object_key: str) -> None:
    await run_in_threadpool(_client().delete_object, Bucket=bucket(), Key=object_key)
