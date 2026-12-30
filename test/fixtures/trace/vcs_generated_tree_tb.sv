// SPDX-License-Identifier: MPL-2.0
module generated_tree #(parameter int Levels = 3) (
  input logic [2**Levels-1:0][3:0] words,
  input logic [2**Levels-2:0] choose,
  output logic [3:0] result
);
  logic [2**(Levels+1)-2:0][3:0] nodes;
  for (genvar lane = 0; lane < 2**Levels; lane++) begin : leaves
    assign nodes[2**Levels-1+lane] = words[lane];
  end
  for (genvar level = 0; level < Levels; level++) begin : levels
    for (genvar lane = 0; lane < 2**level; lane++) begin : branches
      assign nodes[2**level-1+lane] = choose[2**level-1+lane] == 1'b1 ?
        nodes[2**(level+1)-1+lane*2+1] : nodes[2**(level+1)-1+lane*2];
    end
  end
  assign result = nodes[0];
endmodule

module generated_tree_tb;
  logic [7:0][3:0] data;
  logic [6:0] select_bus;
  logic [3:0] q;
  generated_tree dut(.words(data), .choose(select_bus), .result(q));
  initial begin
`ifdef WITH_FSDB
    if ($test$plusargs("dumpFSDB")) begin
      $fsdbDumpfile("live.fsdb");
      $fsdbDumpvars(0, generated_tree_tb, "+all");
    end else
`endif
    begin
      $dumpfile("live.vcd");
      $dumpvars(0, generated_tree_tb);
    end
    data = '0;
    select_bus = '0;
    #1 data[0] = 4'b0100;
    #1 select_bus = '1;
    #1 data[7] = 4'b0x00;
    select_bus[5:3] = 3'b010;
    #1 data[6] = 4'b0z00;
    select_bus[6] = 1'b0;
    #1 $finish;
  end
endmodule
