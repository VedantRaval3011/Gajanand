import mongoose, { Schema, model } from 'mongoose';

// The Day Book's own permanent copy of each loan given. The _id is the loan's own _id.
// `date` is frozen the first time the loan is seen, so "Delete & Reset" (which moves the
// loan date to today) or deleting the loan never moves or removes its Day Book expense.
const DaybookLoanSnapshotSchema = new Schema(
  {
    accountNo: { type: String, required: true },
    holderName: { type: String, default: '' },
    amount: { type: Number, required: true },
    date: { type: Date, required: true },
  },
  { timestamps: true }
);

DaybookLoanSnapshotSchema.index({ date: 1 });

if (process.env.NODE_ENV !== 'production' && mongoose.models.DaybookLoanSnapshot) {
  mongoose.deleteModel('DaybookLoanSnapshot');
}

export default mongoose.models.DaybookLoanSnapshot || model('DaybookLoanSnapshot', DaybookLoanSnapshotSchema);
