// SPDX-License-Identifier: MPL-2.0
module named_pipe #(
  parameter type T = logic,
  parameter int SEL = 3
) (
  input T a, b,
  output T q
);
  T [2:3] lanes;
  T [0:0] stage;
  assign lanes[2] = a;
  assign lanes[3] = b;
  assign stage[0] = lanes[SEL];
  assign q = stage[0];
endmodule

module named_elements_tb;
  logic [4:7] a, b;
  wire [4:7] vector_q;
  wire scalar_q;
  named_pipe #(.T(logic [4:7])) vector_pipe(.a, .b, .q(vector_q));
  named_pipe #(.SEL(2)) scalar_pipe(.a(a[4]), .b(b[4]), .q(scalar_q));
  initial begin
`ifdef WITH_FSDB
    if ($test$plusargs("dumpFSDB")) begin
      $fsdbDumpfile("live.fsdb");
      $fsdbDumpvars(0, named_elements_tb, "+all");
    end else
`endif
    begin
      $dumpfile("live.vcd");
      $dumpvars(0, named_elements_tb);
    end
    a = '0;
    b = '0;
    #1 a = 4'b1010;
    #1 b = 4'bx10z;
    #1 a = 4'bz001;
    #1 b = 4'b0101;
    #1 $finish;
  end
endmodule
