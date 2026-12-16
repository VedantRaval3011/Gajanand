import mongoose, { Schema, model } from 'mongoose';

// The Day Book's own permanent copy of each loan given: one row per loan per loan date.
// The first row's _id is the loan's own _id. When the loan's date changes (the account is
// given a loan again, or "Delete & Reset" moves it to today) a new row is added on the new
// date and the earlier rows stay, so deleting or resetting never moves or removes them.
const DaybookLoanSnapshotSchema = new Schema(
  {
    loanId: { type: Schema.Types.ObjectId }, // missing on the oldest rows: then it is the _id
    accountNo: { type: String, required: true },
    holderName: { type: String, default: '' },
    amount: { type: Number, required: true },
    date: { type: Date, required: true },
    // Taken out of the Day Book by hand (e.g. a test loan). Kept as a mark rather than
    // deleted, so copying loans again never brings it back. The loan itself is not touched.
    removed: { type: Boolean, default: false },
    removedAt: { type: Date },
    removedBy: { type: String },
  },
  { timestamps: true }
);

DaybookLoanSnapshotSchema.index({ date: 1 });
DaybookLoanSnapshotSchema.index({ loanId: 1 });

if (process.env.NODE_ENV !== 'production' && mongoose.models.DaybookLoanSnapshot) {
  mongoose.deleteModel('DaybookLoanSnapshot');
}

export default mongoose.models.DaybookLoanSnapshot || model('DaybookLoanSnapshot', DaybookLoanSnapshotSchema);
