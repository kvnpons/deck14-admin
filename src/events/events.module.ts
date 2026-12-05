import { Module } from '@nestjs/common';
import { EventsController } from './events.controller';
import { PublicEventsController } from './public-events.controller';
import { BookingLinksController } from './booking-links.controller';
import { GoogleModule } from '../google/google.module';
import { EventsService } from './events.service';

@Module({
  imports: [GoogleModule],
  controllers: [EventsController, PublicEventsController, BookingLinksController],
  providers: [EventsService],
})
export class EventsModule {}
