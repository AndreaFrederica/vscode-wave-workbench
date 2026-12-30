// SPDX-License-Identifier: MPL-2.0
module packed_wire #(parameter W = 4) (
  input wire [W-1:0] d,
  output wire [W-1:0] q
);
  assign q = d;
endmodule

module packed_ports_tb;
  localparam int W = 4;
  logic [1:0][W-1:0] data;
  logic [2:3][4:7] ascending;
  logic [1:0][1:2][3:0] cube;
  wire [3:0] low, high, whole, part;
  wire [1:0] middle;
  wire [1:0][3:0] copy;
  packed_wire lo(.d(data[0][3:0]), .q(low));
  packed_wire hi(.d(data[1][3:0]), .q(high));
  packed_wire row(.d(data[1]), .q(whole));
  packed_wire cell_dut(.d(cube[1][2][3:0]), .q(part));
  packed_wire #(.W(2)) mid(.d(ascending[2][5:6]), .q(middle));
  packed_wire dst(.d(low), .q(copy[1][3:0]));
  assign copy[0] = 4'b0;
  initial begin
`ifdef WITH_FSDB
    if ($test$plusargs("dumpFSDB")) begin
      $fsdbDumpfile("live.fsdb");
      $fsdbDumpvars(0, packed_ports_tb, "+all");
    end else
`endif
    begin
      $dumpfile("live.vcd");
      $dumpvars(0, packed_ports_tb);
    end
    data = '0;
    ascending = '0;
    cube = '0;
    #1 data[0] = 4'b1010;
    #1 data[1] = 4'b0101;
    #1 ascending[2] = 4'b1100;
    #1 cube[1][2] = 4'b1011;
    #1 data[0] = 4'bx10z;
    #1 $finish;
  end
endmodule
