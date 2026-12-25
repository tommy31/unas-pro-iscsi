// Piece of the S3 page: the size of a bucket or of a folder, measured by the API of the kit.
// A measure walks every object: the page keeps the one of a whole bucket until something changes it.
// Reads: ext/s3/buckets/<bucket>/usage, which gives { objects, bytes, complete }.
// Used by: pages/s3/BucketList.js, pages/s3/BucketDetails.js, pages/s3/ItemDetails.js, pages/s3/DeleteSelected.js.
kit.define("pages/s3/Usage", function (drive) {
  var paths = drive.use("pages/s3/Paths");
  // The most objects the page deletes in one go: beyond, an S3 client does it.
  var MOST = 1000;
  var kept = {};

  // Measures a folder of a bucket, or the whole bucket without a folder.
  function measure(bucket, prefix) {
    return drive.api.read(paths.bucketPath(bucket, "usage", prefix ? { prefix: prefix } : {})).then(function (usage) {
      if (usage === null) throw new Error("the NAS does not measure " + bucket + "/" + prefix);
      return usage;
    });
  }

  // Returns the measure of a whole bucket, the one already made when there is one.
  function ofBucket(bucket) {
    if (!kept[bucket]) {
      kept[bucket] = measure(bucket, "");
      kept[bucket].catch(function () { delete kept[bucket]; });
    }
    return kept[bucket];
  }

  // Forgets the measure of a bucket, after a change to what it holds.
  function forget(bucket) {
    delete kept[bucket];
  }

  // Tells why the page does not delete what this measure counted, or nothing when it does.
  function tooMany(usage) {
    if (usage.complete && usage.objects <= MOST) return "";
    return "It holds more than " + MOST.toLocaleString("en-US") + " objects: delete them with an S3 client, or delete the folder in Drive.";
  }

  // Writes one part of a measure, "bytes" or "objects".
  function write(usage, part) {
    var value = part === "bytes" ? paths.formatBytes(usage.bytes) : usage.objects.toLocaleString("en-US");
    return (usage.complete ? "" : "More than ") + value;
  }

  return { measure: measure, ofBucket: ofBucket, forget: forget, tooMany: tooMany, write: write };
});
