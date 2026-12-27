# Soggy Admin Backend

Node.js HTTP service for admin workflows on Cloud Run.

## Routes

- `GET /healthz`
- `GET /admin/dashboard`
- `GET /admin/commissions`
- `POST /admin/commissions`
- `DELETE /admin/commissions`
- `GET /admin/products`
- `GET /admin/products/tags`
- `POST /admin/products`
- `DELETE /admin/products`
- `POST /admin/markets`
- `GET /admin/work-queue`
- `POST /admin/work-queue`
- `POST /admin/products/image`
- `GET /admin/products/image-framing`
- `POST /admin/products/image-framing`
- `GET|POST|DELETE /admin/digital-assets`
- `GET|POST /admin/digital-access`

## Digital product administration

Run `soggy-backend/sql-util/digital-assets-migration.sql` against the shared
database first. Save a new digital product as a draft, upload at least one
static, unencrypted PDF from its **Digital files** tab, and then publish it.
The backend prevents an active digital product from losing its final active
PDF.

`DIGITAL_ASSETS_BUCKET` must name a private bucket. The admin runtime service
account needs object read/write access to it. `DIGITAL_ASSET_MAX_UPLOAD_BYTES`
defaults to 50 MiB, and `STOREFRONT_BASE_URL` defaults to
`https://www.soggystitches.com`.

The order workspace shows personalized-file state and supports count resets,
30-day extensions, and replacement links. The dedicated Digital Access tool
adds limit changes, revocation, customer/order search, and the append-only
access history.

## `GET /healthz`

Cheap liveness endpoint for warm-up and monitoring.

Responses:

- `200` with a small JSON payload when the service is up

Example response:

```json
{
  "ok": true,
  "service": "soggy-admin-backend"
}
```

## `GET /admin/dashboard`

Returns the compact summary used by the admin home page: paid revenue, recent orders,
the open commission pipeline, work-queue attention counts, and maker capacity for one
week.

Optional query params:

- `today`: local admin date in `YYYY-MM-DD` format
- `sales_days`: inclusive revenue window from 1 to 366 days (defaults to 30)
- `week_start`: first calendar date to display in `YYYY-MM-DD` format (defaults to the current Sunday)

Revenue includes every captured-payment lifecycle status (`paid`, `scheduled`,
`in_production`, `ready_to_ship`, and `shipped`). Commission revenue is reported
separately when one of those orders contains a commission product id.

## `/admin/work-queue`

Admin API for creator availability, calendar reads, queue reads, and work item status updates.

GET views:

- `GET /admin/work-queue?view=overview`
- `GET /admin/work-queue?view=creators&include_inactive=true`
- `GET /admin/work-queue?view=settings`
- `GET /admin/work-queue?view=availability&creator_id=crt_default`
- `GET /admin/work-queue?view=overrides&creator_id=crt_default&start_date=2026-05-01&end_date=2026-05-31`
- `GET /admin/work-queue?view=calendar&creator_id=crt_default&start_date=2026-05-01&end_date=2026-05-31`
- `GET /admin/work-queue?view=queue&creator_id=crt_default&include_completed=false`

POST actions:

- `upsert_creator`
- `update_settings`
- `replace_weekly_availability`
- `upsert_day_override`
- `delete_day_override`
- `update_work_item`

Work-item changes roll the parent order through `scheduled`, `in_production`, and
`ready_to_ship`. Completed or canceled orders are never rolled backward.

## Order fulfillment

Run `soggy-backend/sql-util/order-fulfillment-migration.sql` against the shared
Postgres database before deploying this version. It adds the fulfillment fields
and expands the order status constraint.

`POST /admin/orders` accepts a `mark_shipped` action for orders in
`ready_to_ship` (or the legacy `created`) status:

```json
{
  "action": "mark_shipped",
  "id": "order-id",
  "carrier": "USPS",
  "tracking_number": "9400...",
  "tracking_url": "https://optional-custom-tracking-url.example",
  "without_tracking": false,
  "notes": "Optional internal note"
}
```

For Market Pickup, Local Delivery, or another untracked fulfillment method,
send `without_tracking: true`; `tracking_number` and `tracking_url` may then be
omitted.

## Local delivery

Run `soggy-backend/sql-util/local-delivery-migration.sql` against the shared
Postgres database before deploying this version; order queries read the new
`orders.delivery_photo_path` column.

- `GET|POST /admin/local-delivery` reads or saves `enabled`,
  `max_distance_miles`, and `flat_rate_cents`.
- `GET|POST|DELETE /admin/orders/delivery-photo?order_id=...` manages the
  optional proof-of-delivery photo (multipart field `image`). It can only be
  changed before the order is delivered. Photos are resized, stripped of
  metadata, and kept under `delivery-photos/` in `PRODUCTS_PRIVATE_BUCKET`.

Completing the order with `mark_shipped` and `without_tracking: true` sends the
delivered email with the photo embedded.

## `GET /admin/commissions`

Returns commission rows from Postgres. If no query params are provided, all rows are returned.

Optional query params:

- `id`
- `submission_key`
- `item_name`
- `yarn_type`
- `yarn_color`
- `attachment_material_type`
- `status`

Filter behavior:

- Each provided query param is applied as an additional filter
- `status=open` returns all rows where `status <> 'closed'`
- `status=closed` matches only rows where `status = 'closed'`
- Any other `status` value is matched exactly

Responses:

- `200` with matching rows
- `204` when no rows match after filtering

Example:

```bash
curl "http://localhost:8080/admin/commissions?status=open&yarn_type=chenille"
```

Example response:

```json
{
  "commissions": [
    {
      "id": "cm_01jnk4rjv4w8d7j8f7j8t9v2g1",
      "submission_key": "d5d30497-1d65-4f93-b7af-7674d9ef7cb7",
      "item_name": "Pastel dragon plush",
      "item_description": "A medium-sized crochet dragon in mint green with cream accents.",
      "yarn_type": "chenille",
      "yarn_color": "#7ed6c2",
      "attachment_material_type": "yarn-only",
      "storage_bucket": "soggy-commissions",
      "upload_directory": "2026/03/02/pastel-dragon-plush",
      "storage_images": [],
      "meta_path": "2026/03/02/pastel-dragon-plush/meta.json",
      "signed_url_expires_at": "2026-03-02T18:25:00.000Z",
      "prepared_at": "2026-03-02T18:15:00.000Z",
      "status": "received",
      "time_cost": 14,
      "ship_date": "2026-03-21",
      "total_cost": 8500,
      "requires_commit": true,
      "created_at": "2026-03-05T15:01:02.123Z",
      "updated_at": "2026-03-09T18:44:55.000Z"
    }
  ]
}
```

## `POST /admin/commissions`

Updates an existing commission row by id. This endpoint never inserts.

Request body (`application/json`):

```json
{
  "id": "cm_01jnk4rjv4w8d7j8f7j8t9v2g1",
  "time_cost": 14,
  "ship_date": "2026-03-21",
  "total_cost": 8500,
  "status": "quoted",
  "requires_commit": true
}
```

## `DELETE /admin/commissions`

Deletes a commission row by id.

Required query params:

- `commissionId`: the commission id to delete

Responses:

- `204` when the commission is deleted
- `404` when no matching commission exists
- `400` when `commissionId` is missing

Example:

```bash
curl -X DELETE "http://localhost:8080/admin/commissions?commissionId=cm_01jnk4rjv4w8d7j8f7j8t9v2g1"
```

Notes:

- `id` is required
- At least one of `time_cost`, `ship_date`, `total_cost`, `status`, or `requires_commit` must be present
- `time_cost` and `total_cost` accept non-negative integers or `null`
- `ship_date` accepts a `YYYY-MM-DD` string or `null`
- `status` accepts a non-empty string
- `requires_commit` accepts a boolean

Responses:

- `200` when the commission is updated
- `404` when no matching commission exists

Example response:

```json
{
  "commission": {
    "id": "cm_01jnk4rjv4w8d7j8f7j8t9v2g1",
    "status": "received",
    "time_cost": 14,
    "ship_date": "2026-03-21",
    "total_cost": 8500,
    "requires_commit": true,
    "created_at": "2026-03-05T15:01:02.123Z",
    "updated_at": "2026-03-09T18:44:55.000Z"
  }
}
```

## `GET /admin/products`

Returns all products from Postgres.

Optional query params:

- `productId`: return only the matching product id

Response (`200`):

```json
{
  "products": [
    {
      "id": "leggy_frog",
      "title": "Leggy Frog",
      "description": "A very long frog",
      "sell_price_cents": 4200,
      "days_to_create": 1.5,
      "weight": 8,
      "length": 6.5,
      "width": 4,
      "height": 3.25,
      "image_urls": [
        "https://cdn.example.com/leggy_frog/leggy-frog-watermarked.jpg"
      ],
      "product_images": [
        {
          "id": "12",
          "product_id": "leggy_frog",
          "path": "leggy_frog/leggy-frog-20260305-150102123-watermarked.jpg",
          "original_path": "leggy_frog/leggy-frog-20260305-150102123.jpg",
          "thumbnail_path": "leggy_frog/leggy-frog-20260305-150102123-thumbnail.jpg",
          "alt": null,
          "sort_order": 0
        }
      ],
      "created_at": "2026-03-05T15:01:02.123Z",
      "updated_at": "2026-03-05T15:01:02.123Z"
    }
  ]
}
```

Filtered example:

```bash
curl "http://localhost:8080/admin/products?productId=leggy_frog"
```

## `GET /admin/products/tags`

Returns every reusable product tag from the `tags` table, including tags that are not currently attached to a returned product.

Response (`200`):

```json
{
  "tags": [
    {
      "id": "tag_lgbtq",
      "slug": "lgbtq",
      "name": "LGBTQ+",
      "product_count": 4
    }
  ]
}
```

## `POST /admin/products`

Creates or updates a product row in Postgres.

Request body (`application/json`):

```json
{
  "id": "leggy_frog",
  "title": "Leggy Frog",
  "description": "A very long frog",
  "sell_price_cents": 4200,
  "days_to_create": 1.5,
  "weight": 8,
  "length": 6.5,
  "width": 4,
  "height": 3.25
}
```

Response:

- `201` when a new product is created
- `200` when an existing product is updated

If the product id already exists, `title`, `description`, `sell_price_cents`, `days_to_create`, `weight`, `length`, `width`, and `height` are overwritten, `updated_at` is refreshed, and `created_at` is preserved.

Example response:

```json
{
  "product": {
    "id": "leggy_frog",
    "title": "Leggy Frog",
    "description": "A very long frog",
    "sell_price_cents": 4200,
    "days_to_create": 1.5,
    "weight": 8,
    "length": 6.5,
    "width": 4,
    "height": 3.25,
    "image_urls": [],
    "product_images": [],
    "created_at": "2026-03-05T15:01:02.123Z",
    "updated_at": "2026-03-05T15:01:02.123Z"
  }
}
```

## `DELETE /admin/products`

Deletes a product row by id.

Required query params:

- `productId`: the product id to delete

Responses:

- `204` when the product is deleted
- `404` when no matching product exists
- `400` when `productId` is missing

Example:

```bash
curl -X DELETE "http://localhost:8080/admin/products?productId=leggy_frog"
```

## `/admin/markets`

Manages rows in the public `markets` table by the stable spreadsheet/admin key
`market_id`.

Methods:

- `GET /admin/markets`: list all markets ordered by `start_time`
- `GET /admin/markets?market_id=:id`: fetch one market
- `POST /admin/markets`: create or update a market by `market_id`
- `PUT /admin/markets`: create or update a market by `market_id`
- `DELETE /admin/markets?market_id=:id`: delete one market

Request body (`application/json`):

```json
{
  "market_id": "soggy_spring_craft_market_20260516t140000z",
  "title": "Soggy Spring Craft Market",
  "street_address": "123 River Rd",
  "city": "Richmond",
  "state": "VA",
  "start_time": "2026-05-16T10:00:00-04:00",
  "end_time": "2026-05-16T16:00:00-04:00",
  "description": "Outdoor booth by the fountain.",
  "link": "https://example.com/events/soggy-spring-craft-market"
}
```

Notes:

- `market_id`, `title`, `street_address`, `city`, `state`, and `start_time` are required
- `end_time`, `description`, and `link` may be `null`
- `start_time` and `end_time` must be ISO 8601 timestamps with a timezone offset
- `end_time` must be greater than or equal to `start_time` when provided
- `camelCase` aliases are accepted for `marketId`, `streetAddress`, `startTime`, and `endTime`
- `id` is also accepted as an alias for `market_id`
- Past events may be created, edited, or deleted

Match behavior:

- `market_id` is the only insert/update identity
- Existing rows with the same `market_id` are updated
- Missing `market_id` rows are inserted

Responses:

- `201` when a new row is created
- `200` when an existing row is updated or fetched
- `204` when a row is deleted
- `404` when a requested row does not exist

Example response:

```json
{
  "action": "updated",
  "market": {
    "market_id": "soggy_spring_craft_market_20260516t140000z",
    "id": "soggy_spring_craft_market_20260516t140000z",
    "street_address": "123 River Rd",
    "city": "Richmond",
    "state": "VA",
    "start_time": "2026-05-16T14:00:00.000Z",
    "end_time": "2026-05-16T20:00:00.000Z",
    "title": "Soggy Spring Craft Market",
    "description": "Outdoor booth by the fountain.",
    "link": "https://example.com/events/soggy-spring-craft-market",
    "created_at": "2026-05-01T12:00:00.000Z",
    "updated_at": "2026-05-08T12:00:00.000Z"
  }
}
```

## `POST /admin/products/image`

Accepts `multipart/form-data` and uploads:

1. Original image to private bucket
2. Watermarked image to public bucket
3. Initial thumbnail image to thumbnail bucket

Form fields:

- `image` (required file)
- `productId` (required for DB relation; used as folder prefix)
- `alt` (optional text for `product_images.alt`)
- `sort_order` or `sortOrder` (optional non-negative integer)

When image upload succeeds, a `product_images` row is also written using the public image path.
The `product_images` row is reserved before processing/upload; if later processing/upload fails, the row is rolled back.
New uploads also persist `original_path` and `thumbnail_path` for later cleanup.

Duplicate prevention:

- App-level duplicate check is enforced for `product_id + path`
- Advisory locking is used per product id to avoid race-condition duplicates
- If duplicate path already exists, a new row is not inserted

Sort-order behavior:

- If `sort_order` is provided, existing rows at or above that value are shifted up by `+1`
- If not provided, the row is appended to the end (`max(sort_order) + 1`)

Object naming convention:

- Folder prefix is product id: `/<productId>/...`
- Filenames use original base name + UTC timestamp:
  - `<originalBase>-YYYYMMDD-HHMMSSmmm.<ext>`
  - `<originalBase>-YYYYMMDD-HHMMSSmmm-watermarked.<ext>`
  - `<originalBase>-YYYYMMDD-HHMMSSmmm-thumbnail.<ext>`

## `/admin/products/image-framing`

Authenticated framing workflow for existing product images.

- `GET ?image_id=:id` returns a browser-safe preview generated from the private original.
- `GET ?asset=watermark` returns the watermark used by the editor preview.
- `POST` validates normalized crop coordinates, generates 4:5, square, and 16:9
  renditions from the private original, applies the watermark after each crop, and
  atomically advances `framing_revision` after the versioned GCS uploads succeed.

Example POST body:

```json
{
  "image_id": 42,
  "expected_revision": 0,
  "framing": {
    "version": 1,
    "focal_point": { "x": 0.5, "y": 0.4 },
    "crops": {
      "portrait_4_5": { "x": 0.2, "y": 0, "width": 0.6, "height": 1 },
      "square_1_1": { "x": 0.125, "y": 0, "width": 0.75, "height": 1 },
      "landscape_16_9": { "x": 0, "y": 0.125, "width": 1, "height": 0.75 }
    }
  }
}
```

For legacy rows without `original_path`, the handler derives the matching private
object from a `*-watermarked.<ext>` public path, tries supported source extensions,
and backfills the recovered path. Images without a matching private original return
`422`; the public watermarked asset is never used as the crop source.

## `DELETE /admin/products/image`

Deletes one product image row and removes its objects from GCS.

Required query params:

- `imageId`: the `product_images.id` value to remove

Responses:

- `200` with the deleted `product_image`
- `404` when no matching image exists
- `400` when `imageId` is missing

The handler deletes the public watermarked image, the thumbnail, and the original upload. For older rows that predate `original_path` and `thumbnail_path`, it falls back to the legacy naming convention to find the stored objects.

## Local setup

1. Install dependencies:

```bash
npm install
```

2. Configure env:

```bash
cp .env.example .env
```

3. Apply schema:

```bash
psql "$DATABASE_URL" -f product-schema.sql
```

4. Run:

```bash
npm start
```

## Deploy to Cloud Run

`deploy.sh` defaults to project `soggy-stitches`.

Required deploy env vars:

- either `INSTANCE_CONNECTION_NAME` or `DB_HOST`

Production deploys use Cloud SQL IAM database authentication by default. The
runtime identity defaults to
`soggy-admin-backend@PROJECT_ID.iam.gserviceaccount.com`; it needs Cloud SQL
Client, Cloud SQL Instance User, and database privileges for its IAM database
user. The app uses the Cloud SQL Node.js Connector over private IP and does
not receive `DB_USER` or `DB_PASS`.

The deploy reads `INSTANCE_CONNECTION_NAME` from Secret Manager to configure
the service, and injects only `DB_NAME` and `INTEGRATIONS_INTERNAL_SECRET` as
runtime secrets.

Use `DB_IAM_AUTH=false` only for a deliberate password-authentication rollback.
In that mode, `DB_USER` and `DB_PASS` are again mapped from Secret Manager.
Apply schema migrations through a controlled database migration step before an
IAM deploy; the IAM runtime intentionally does not perform schema DDL.

Optional overrides:

- `SECRET_PROJECT_ID` default: `PROJECT_ID`
- `DB_USER_SECRET_NAME`
- `DB_PASS_SECRET_NAME`
- `DB_NAME_SECRET_NAME`
- `INSTANCE_CONNECTION_NAME_SECRET_NAME`
- `DB_USER_SECRET_VERSION` default: `latest`
- `DB_PASS_SECRET_VERSION` default: `latest`
- `DB_NAME_SECRET_VERSION` default: `latest`
- `INSTANCE_CONNECTION_NAME_SECRET_VERSION` default: `latest`
- `DB_IAM_AUTH` default: `true`
- `DB_IAM_USER` default: `soggy-admin-backend@PROJECT_ID.iam`
- `RUNTIME_SERVICE_ACCOUNT` default:
  `soggy-admin-backend@PROJECT_ID.iam.gserviceaccount.com`
- `NO_TRAFFIC=true` and `TRAFFIC_TAG=iam-canary` for a tagged zero-traffic
  canary revision

The Cloud Run runtime service account must have access to any secrets injected into the service environment.

Example:

```bash
INVOKER_SERVICE_ACCOUNT=bruno-invoker@soggy-stitches.iam.gserviceaccount.com \
./deploy.sh
```

If your secret names differ from the defaults:

```bash
DB_NAME_SECRET_NAME=prod-db-name \
INSTANCE_CONNECTION_NAME_SECRET_NAME=prod-instance-connection-name \
./deploy.sh
```
