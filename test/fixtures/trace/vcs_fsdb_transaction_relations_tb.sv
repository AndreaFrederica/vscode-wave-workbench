// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module relation_tb;
  bit clk;
  always #1 clk = !clk;
  longint unsigned stream, first, transaction_ids[320];

  initial begin
    $fsdbDumpfile("relations.fsdb");
    if ($test$plusargs("TRANSACTIONS_ONLY")) $fsdbDumpvars(0, relation_tb, "+glitch=0", "+sequence");
    else $fsdbDumpvars(0, relation_tb);
    stream = $fsdbTrans_create_stream_begin("tb.relations");
    $fsdbTrans_create_stream_end(stream);
    for (int i = 0; i < 320; i++) begin
      #1;
      transaction_ids[i] = $fsdbTrans_begin(stream, "+type+transaction");
      case (i)
        0: first = transaction_ids[i];
        5: begin
          $fsdbTrans_add_relation("parent_child", transaction_ids[1], transaction_ids[3]);
          $fsdbTrans_add_relation("parent_child", transaction_ids[2], first);
          $fsdbTrans_add_relation("succ_pred", transaction_ids[3], first);
          $fsdbTrans_add_relation("ce_link", first, transaction_ids[4]);
          $fsdbTrans_add_relation("annotates_to", transaction_ids[4], transaction_ids[5]);
          $fsdbTrans_add_relation("belongs_to", transaction_ids[4], transaction_ids[5]);
        end
        10: $fsdbTrans_add_relation("parent_child", transaction_ids[1], transaction_ids[10]);
        270: begin
          $fsdbTrans_add_relation("parent_child", transaction_ids[1], transaction_ids[10]);
          $fsdbTrans_add_relation("succ_pred", transaction_ids[263], transaction_ids[267]);
          $fsdbTrans_add_relation("ce_link", transaction_ids[269], transaction_ids[1]);
          $fsdbTrans_add_relation("wide_first", transaction_ids[270], transaction_ids[269]);
          $fsdbTrans_add_relation("pred_succ", transaction_ids[266], transaction_ids[264]);
        end
        280: $fsdbTrans_add_relation("parent_child", transaction_ids[280], transaction_ids[1]);
        default: begin end
      endcase
    end
    #3;
    $fsdbTrans_end(first);
    #2;
    $finish;
  end
endmodule
