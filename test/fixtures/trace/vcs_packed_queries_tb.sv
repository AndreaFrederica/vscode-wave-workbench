// SPDX-License-Identifier: MPL-2.0
module packed_queries #(parameter int W = 8) (
  input wire [W-1:0] d,
  input wire [4:7] a,
  output wire hi, lo, first, last,
  output wire [W-2:0] upper,
  output wire [31:0] info,
  output wire [7:0] repeated
);
  assign hi = d[$high(d)];
  assign lo = d[$low(d)];
  assign first = a[$left(a)];
  assign last = a[$right(a)];
  assign upper = d[$high(d):1];
  assign info = $bits(d) + $size(a) + $high(a) + $low(a) + $clog2(5);
  if (W > 1) begin : gen_levels
    localparam int unsigned LEVELS = $clog2(W);
    assign repeated = LEVELS == 2 ? {($clog2(W)){d[W-1], d[0]}} : 8'hff;
  end
endmodule

module packed_queries_tb;
  logic [3:0] data;
  logic [4:7] ascending;
  wire hi, lo, first, last;
  wire [2:0] upper;
  wire [31:0] info;
  wire [7:0] repeated;
  packed_queries #(.W(4)) dut(
    .d(data), .a(ascending), .hi(hi), .lo(lo), .first(first), .last(last),
    .upper(upper), .info(info), .repeated(repeated)
  );
  initial begin
`ifdef WITH_FSDB
    if ($test$plusargs("dumpFSDB")) begin
      $fsdbDumpfile("live.fsdb");
      $fsdbDumpvars(0, packed_queries_tb);
    end else
`endif
    begin
      $dumpfile("live.vcd");
      $dumpvars(0, packed_queries_tb);
    end
    data = 4'b0000;
    ascending = 4'b0000;
    #2 data = 4'b1000;
    #1 ascending = 4'b1000;
    #1 data = 4'b1001;
    #1 ascending = 4'b1001;
    #1 data = 4'bx10z;
    #2 $finish;
  end
endmodule
